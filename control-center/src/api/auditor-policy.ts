import {assessSessionDiagnostic} from "./auditor-session-diagnostics.js";
import { dependencyAuthorized } from "./auditor-dependencies.js";
import { assessProjectTest } from "./auditor-project-tests.js";
import { isSensitiveFilesystemPath } from "./filesystem-guards.js";
/**
 * Auditor de permisos de la fábrica.
 *
 * This is a deterministic, fail-closed policy, not a language model
 * improvising security decisions. It never expands read-only profiles.
 * Unknown operations and user questions must reach the human queue.
 */
import { isAbsolute, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { assessCapabilityCommand, assessScopedTestCommand, nativeSegmentResources } from "./auditor-capabilities.js";
import { assessDiagnosticCommand, assessIndependentDiagnostic, matchDiagnosticResources } from "./diagnostic-policy.js";
import { catalogTestCandidate, assessCatalogTest } from "./auditor-test-catalog.js";
import { diagnosticCandidate, assessCatalogDiagnostic } from "./auditor-diagnostic-catalog.js";
import { assessAuthorizedGitWorkflow, isGitWorkflowInspection, isContextualGitInspection, nativeGitCommandMatches, type GitRoundAuthority } from "./git-workflow-policy.js";

export type AuditorVerdict = "auto" | "human" | "block";
export interface AuditorAssessment {
  verdict: AuditorVerdict;
  reason: string;
  category: "inspection" | "test" | "browser" | "workspace" | "high-risk" | "unknown";
}

export interface AuditorToolRequest {
  engine: "claude" | "opencode";
  toolName: string;
  input: unknown;
  projectPath: string;
  roundInstructions?: string;
  capabilityScope?: string;
  automaticTesterVerification?: boolean;
  automaticTesterCatalog?: boolean;
  automaticTesterInspection?: boolean;
  permissionProfile: "read-only" | "workspace-write" | "approval-required";
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function isWithinProject(path: string, root: string): boolean {
  const destination = resolve(root, path);
  const rel = relative(resolve(root), destination);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}

/**
 * Reject dangerous process control even when it is described as a test cleanup.
 * A command string is NOT a proof of ownership. Future support for stopping
 * temporary processes must use a process handle recorded by the orchestrator.
 */
export function isProtectedShellCommand(command: string): boolean {
  return /(?:^|[^\w])(?:pkill|killall|kill|fuser|shutdown|reboot|poweroff|halt|sudo|su|doas|rm|rmdir|shred|mkfs|dd|wipefs|format|truncate)(?=\s|$|[;|&])/i.test(command)
    || /\bsystemctl\s+(?:--user\s+)?(?:stop|restart|disable|mask|kill|poweroff)\b/i.test(command)
    || /\bgit\s+(?:-C\s+\S+\s+)?(?:reset\s+--hard|clean\b|push\s+--force|branch\s+-D)\b/i.test(command)
    || /\bdocker\s+(?:stop|kill|rm|system\s+prune)\b/i.test(command)
    || /\bpodman\s+(?:stop|kill|rm|system\s+prune)\b/i.test(command);
}

/**
 * Allow the precise, side-effect-limited output wrapper used by Claude Code
 * when displaying a known npm verification script. Never permit arbitrary
 * pipelines, extra shell segments, alternate npm subcommands, redirection
 * targets or post-processing scripts.
 *
 * Bash expands PIPESTATUS[0] from the immediately preceding pipeline when
 * entering the echo command. This keeps the test's real result observable.
 */
export function isBoundedTestOutputPipeline(command: string): boolean {
  if (command.length > 250 || /[\r\n\x00-\x1f`]/.test(command)) return false;
  const match = /^(npm run (check|test:unit|smoke)) 2>&1 \| tail -([1-9]\d?|100); echo "(CHECK|UNIT|TEST|SMOKE)_EXIT=\$\{PIPESTATUS\[0\]\}"$/.exec(command);
  if (!match) return false;
  const kind = match[2];
  const label = match[4];
  return (
    (kind === "check" && label === "CHECK") ||
    (kind === "test:unit" && (label === "UNIT" || label === "TEST")) ||
    (kind === "smoke" && label === "SMOKE")
  );
}

function isSafeShell(command: string): boolean {
  const value = command.trim();
  if (isBoundedTestOutputPipeline(value)) return true;
  if (!value || value.length > 1200 || /[\r\n;|&<>\x00-\x1f`]/.test(value.replace(/ 2>&1$/, ""))) {
    // Stderr may be merged into stdout, but arbitrary redirects and pipelines
    // must never be inferred safe from a matching command prefix.
    return false;
  }
  // The common OpenCode shell renderer uses echo to display a test's native
  // exit status and other fixed separators. Interpolation is allowed ONLY for
  // the exact shell status variables, never arbitrary command expansion.
  if (/^echo "(?:=== [A-Z][A-Z0-9 _()-]{0,40} ===|check-ok|exit(?:_ref|_heads)?=\$\?)"$/.test(value)) return true;
  if (/^echo (?:'---[A-Za-z0-9 _()/\-]{0,40}---'|"---[A-Za-z0-9 _()/\-]{0,40}---"|'---'|"---"|"(?:CHECK_EXIT|EXIT|EXIT_CODE|UNIT_EXIT|TEST_EXIT|SMOKE_EXIT|CACHED_EXIT|EXIT_DIFF|EXIT_CACHED)=\$\?"|"(?:CHECK_EXIT|EXIT|EXIT_CODE|UNIT_EXIT|TEST_EXIT|SMOKE_EXIT)=\$\{PIPESTATUS\[0\]\}")$/.test(value)) {
    return true;
  }
  if (/[\$\\*?]/.test(value)) return false;
  // Diagnósticos de identidad de herramienta: consultas de solo lectura,
  // exactas y sin efecto sobre el proyecto (`--version` sin argumentos).
  // Evitan interrupciones humanas por un diagnóstico trivial. El conjunto
  // es cerrado: sin argumentos adicionales, sin metacaracteres ni rutas;
  // cualquier variante (flags extra, `-v`, `python` sin 3, archivo de
  // entrada, cadenas con `;`, `&&`, `|`, `>`, `$` o backticks) no casa y
  // sigue requiriendo valoración humana.
  if (/^(?:node|npm|python3|jq) --version$/.test(value)) return true;
  // Inspection-only filter commands: no filenames, shell redirection or scripts.
  if (/^(?:head -(?:[1-9]\d?|c [1-9]\d{0,4})|tail -[1-9]\d{0,2})$/.test(value)) return true;
  // Git inspection: recognize concrete options, not provider wildcard proposals.
  // Keep option names separate from path arguments so flags such as --ext-diff,
  // --no-index and --output cannot be admitted as arbitrary path strings.
  if (/^git status(?:\s+(?:-sb|-s|-b|--short|--porcelain(?:=v[12])?|--branch|-u(?:all|normal|no)?|--untracked-files(?:=(?:all|normal|no))?))*$/.test(value)) return true;
  if (/^git (?:branch --show-current|rev-parse (?:HEAD|--show-toplevel|--is-inside-work-tree|--abbrev-ref HEAD|origin\/master)|log -(?:[1-9]|1\d|20)(?: --oneline)?|log --oneline -(?:[1-9]|1\d|20)|log origin\/master -1 --format='%H %s')$/.test(value)) return true;
  if (/^git log -[1235] --format='%H %s'$/.test(value)) return true;
  if (/^git show (?:(?:--stat |--name-only --format="" )[0-9a-f]{7,40}|[0-9a-f]{7,40} (?:--stat|--name-only --format="")|--stat --format='%H%n%an%n%s' [0-9a-f]{7,40})$/.test(value)) return true;
  if (value === "git diff" || value.startsWith("git diff ")) {
    const args = value.slice("git diff".length).trim().split(/\s+/).filter(Boolean);
    const allowedOption = /^(?:--stat|--check|--numstat|--name-only|--name-status|--cached|--staged|--unified=\d+|-U\d+)$/;
    let pathOnly = false;
    return args.every((arg) => {
      if (!pathOnly && arg === "--") { pathOnly = true; return true; }
      if (!pathOnly && allowedOption.test(arg)) return true;
      // Relative workspace paths only; no option-like tokens, traversal or
      // sensitive Git metadata. Unknown flags must go to the human queue.
      return /^[\w.][\w./-]*$/.test(arg) &&
        !arg.split("/").some((part) => part === ".." || part === ".git" || part.startsWith(".env"));
    });
  }
  if (/^(?:npm run (?:check|test:unit|smoke)|bash scripts\/smoke-test\.sh)(?: 2>&1)?$/.test(value)) return true;
  if (/^(?:pwd|ss -ltnp?|node --check [\w./-]+\.js)$/.test(value)) return true;
  return false;
}

// Claude submits the complete Bash invocation, while OpenCode often
// submits concrete segments. Use the same inspection classifier for both.
// Each segment is a closed grammar, never a generic shell allow-list.
function isSafeGitInspectionSegment(segment: string, root: string, contextual: boolean): boolean {
  if (segment.startsWith("echo ")) return isSafeShell(segment);
  let body = segment;
  const bounded = /^(git .+) \| head -(?:n )?(?:[1-9]\d?|100)$/.exec(body);
  if (bounded) body = bounded[1]!;
  body = body.replace(/ 2>&1$/, "");
  const timed = /^timeout (?:[1-9]|[1-9]\d|1[01]\d|120) (git ls-remote .+)$/.exec(body);
  if (timed) body = timed[1]!;
  if (!body.startsWith("git ") && body !== "type -a git") return false;
  if (isContextualGitInspection(body) && !contextual) return false;
  return isSafeShell(body) || isGitWorkflowInspection(body, root);
}

function isSafeGitInspectionChain(command: string, projectPath: string, cwd?: string): boolean {
  if (!isAbsolute(projectPath) || command.length > 2400 ||
      /[\r\n\x00-\x1f\x60]/.test(command)) return false;
  const parts = command.trim().split(/ && |; /);
  if (parts.length > 20) return false;
  let explicitRoot = false;
  if (parts[0]?.startsWith("cd ")) {
    if (/["'&|;<>$\x60\\]/.test(projectPath)) return false;
    if (parts.shift() !== 'cd "' + projectPath + '"' ||
        !command.trim().startsWith('cd "' + projectPath + '" && ')) return false;
    explicitRoot = true;
  }
  // A semicolon after a failed cd could execute in the previous directory.
  // Therefore it requires independently verified current cwd at the root.
  const hasSemicolon = command.includes("; ");
  const rootCwd = cwd === projectPath;
  if (explicitRoot && hasSemicolon && !rootCwd) return false;
  const contextual = rootCwd || (explicitRoot && !hasSemicolon);
  return parts.some(part => /^(?:git |timeout \d+ git )/.test(part)) &&
    parts.every(part => isSafeGitInspectionSegment(part, projectPath, contextual));
}

/** Explicitly disabling the engine's sandbox is never an ordinary grant.
 * Check both the policy and the mandatory Claude PreToolUse hook. */
export function requestsSandboxBypass(input: unknown): boolean {
  const record = object(input);
  return Object.prototype.hasOwnProperty.call(record, "dangerouslyDisableSandbox") &&
    record.dangerouslyDisableSandbox !== false && record.dangerouslyDisableSandbox !== undefined;
}

// Only the selected project's existing wrapper, with bounded test/build
// tasks. Like npm test this executes project code: trusted workspace only.
function isSafeGradleVerification(command: string, projectPath: string): boolean {
  if (!isAbsolute(projectPath) || command.length > 1200 ||
      /[\r\n\x00-\x1f\x60\\]/.test(command)) return false;
  let body = command.trim();
  const prefix = 'cd "' + projectPath + '" && ';
  if (body.startsWith("cd ")) {
    if (/["'&;$|<>\x60\\]/.test(projectPath) || !body.startsWith(prefix)) return false;
    body = body.slice(prefix.length);
  }
  // Tail is bounded; without PIPESTATUS the displayed shell exit is not
  // evidence of Gradle success. The runtime logs that limitation.
  const pipeline = / 2>&1 \| tail -(?:n )?(?:[1-9]\d?|100)(?:; echo "(?:EXIT_CODE|exit|TEST_EXIT)=\$\{PIPESTATUS\[0\]\}")?$/;
  body = body.replace(pipeline, "").replace(/ 2>&1$/, "");
  if (!/^\.\/gradlew (?:test|build|check|(?::[A-Za-z0-9_-]+)+:test)(?: (?:(?::[A-Za-z0-9_-]+)+:test|--console=plain|--rerun-tasks|--offline|--no-daemon)){0,12}$/.test(body)) return false;
  try {
    const wrapper = resolve(projectPath, "gradlew");
    const info = lstatSync(wrapper);
    return realpathSync(projectPath) === projectPath && info.isFile() &&
      !info.isSymbolicLink() && realpathSync(wrapper) === wrapper;
  } catch { return false; }
}

function getShellCommand(tool: string, input: Record<string, unknown>): string | null {
  if (tool !== "shell" && tool !== "Bash") return null;
  return typeof input.command === "string" ? input.command : null;
}

function checkBrowserAction(name: string, input: Record<string, unknown>, projectPath: string): AuditorAssessment {
  if (/^playwright_browser_(?:snapshot|tabs|console_messages|close)$/.test(name)) {
    return { verdict: "auto", category: "browser", reason: "Inspección de navegador sin escritura solicitada." };
  }
  if (name === "playwright_browser_resize" &&
      Number.isInteger(input.width) && Number(input.width) >= 320 && Number(input.width) <= 3840 &&
      Number.isInteger(input.height) && Number(input.height) >= 240 && Number(input.height) <= 2400) {
    return { verdict: "auto", category: "browser", reason: "Cambio de tamaño del navegador de pruebas." };
  }
  if (name === "playwright_browser_navigate" && typeof input.url === "string") {
    try {
      const url = new URL(input.url);
      if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
          /^\/((?:api\/health)?)$/.test(url.pathname) && !url.search && !url.hash) {
        return { verdict: "auto", category: "browser", reason: "Navegación GET al inicio o salud de un servidor local." };
      }
    } catch { /* Human must inspect malformed URLs. */ }
  }
  if (name === "playwright_browser_take_screenshot") {
    const file = input.filename;
    let confined = file === undefined || file === null;
    if (typeof file === "string" && /^\.playwright-mcp\/[\w.-]+\.png$/.test(file) &&
        isWithinProject(file, projectPath)) {
      // Do not overwrite a symlink that escapes the project or a screenshot
      // folder redirected to another directory.
      const absoluteTarget = resolve(projectPath, file);
      try {
        const folder = lstatSync(resolve(projectPath, ".playwright-mcp"));
        const output = (() => { try { return lstatSync(absoluteTarget); } catch { return null; } })();
        confined = folder.isDirectory() && !folder.isSymbolicLink() && !output?.isSymbolicLink();
      } catch { confined = false; }
    }
    if (confined) {
      return { verdict: "auto", category: "browser", reason: "Captura de pantalla confinada al directorio de pruebas." };
    }
  }
  return {
    verdict: "human", category: "browser",
    reason: "La acción del navegador puede alterar la sesión o sus datos; se requiere revisión humana."
  };
}

/**
 * A narrowly scoped exception to approval-required, only when the runtime
 * establishes that an enabled automatic Tester was asked to execute tests.
 * Tests run trusted project code: this is NOT an OS sandbox. No arbitrary
 * package scripts, lifecycle hooks, external test roots or shell programs.
 */
export function hasExplicitTesterExecutionRequest(instructions: string): boolean {
  const normalized = instructions.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  // A restriction explicitly and exclusively addressed to the Implementer
  // must not negate a separate positive Tester authorization. Accept only
  // this closed clause form; other negations and ambiguous subjects remain
  // fail-closed. Do not remove anything addressed to the Tester.
  const text = normalized.replace(/(^|[.!;\n])\s*(?:el )?implementador (?:(?:solo modifica|modifica (?:solo|solamente|unicamente)) [a-z0-9_./-]+ y )?no (?:ejecuta|ejecute) (?:las )?pruebas(?=\s*(?:[.!;\n]|$))/g, "$1");
  // Questions, quoted examples, conditionals and negated execution are not
  // authority. A standalone positive imperative is required.
  if (/[?¿]/.test(text) || /\b(?:ejemplo|simula|simular|hipotetic|no ejec|sin ejec|no quiero que|no debes?|nunca|evita)\b/.test(text)) return false;
  if (/(?:^|[.!;\n])[^.!;\n]{0,150}\b(?:no|sin|prohibido|abstente|evita)\b[^.!;\n]{0,100}\b(?:ejecut\w*|corr\w*|lanz\w*|realiz\w*|hag\w*|hac\w*)\b[^.!;\n]{0,40}\b(?:pruebas?|tests?)\b/.test(text)) return false;
  if (/(?:^|[.!;\n])[^.!;\n]{0,150}\b(?:no|sin|prohibido|abstente|evita)\b[^.!;\n]{0,100}\b(?:ejecut\w*|corr\w*|lanz\w*)\b[^.!;\n]{0,40}(?:node --test|npm test)\b/.test(text)) return false;
  return /(?:^|[.!;\n])\s*(?:por favor[, ]+)?(?:ejecuta|ejecute|corre|corra|realiza|realice|lanza|lance|haz|haga)\s+(?:(?:las|los|todas|todos|nuestras|nuestros)\s+){0,3}(?:pruebas?|tests?)\b/.test(text) ||
    /(?:^|[.!;\n])\s*(?:por favor[, ]+)?(?:ejecuta|ejecute|corre|corra|lanza|lance)\s+(?:`(?:node --test|npm test)`|(?:node --test|npm test))(?=\s*(?:[.!;]|$)|\s+y\s+(?:entrega|reporta|informa|muestra)\b)/.test(text);
}

/** Read-only Git receipts for a task-authorized automatic Tester. Only
 * repository metadata and bounded patches; never a wildcard, arbitrary options,
 * revision expressions, configured diff helpers, pipelines or environment overrides.
 * Git is executed in a trusted repository (not an OS sandbox). */
export function assessAutomaticTesterGitInspection(command: string, input: Record<string, unknown>, root: string): AuditorAssessment | null {
  if (input.workdir !== root || (input.cwd !== undefined && input.cwd !== root) ||
      input.env !== undefined || input.environment !== undefined || requestsSandboxBypass(input)) return null;
  if (command.length > 1200 || /[\r\n\x00-\x1f]/.test(command)) return null;
  const status = /^git status(?: (?:-sb|-s|--short|--porcelain(?:=v[12])?|--branch|-u(?:all|normal|no)?|--untracked-files(?:=(?:all|normal|no))?))*$/.test(command);
  const diff = /^git diff(?: (--stat|--numstat|--name-only|--name-status|--check|-U[0-9]|--unified=[0-9]))?(?: (?:-- )?([A-Za-z0-9_.\/-]+(?: [A-Za-z0-9_.\/-]+){0,15}))?$/.exec(command);
  const show = /^git show (?:--stat --oneline [0-9a-f]{7,40}|-s --format=%H%n%(?:ci|ad)%n%s HEAD)$/.test(command);
  const ref = /^git rev-parse --verify refs\/heads\/[A-Za-z0-9_][A-Za-z0-9_-]{0,100}$/.test(command);
  if (!status && !diff && !show && !ref && !["git log -1 --oneline --decorate","git rev-parse --short HEAD","git rev-parse HEAD","git rev-parse --show-toplevel","git rev-parse --abbrev-ref HEAD"].includes(command)) return null;
  // Patch content requires an explicit list of regular project files.
  if (diff && (!diff[1] || /^(?:-U|--unified=)/.test(diff[1])) && !diff[2]) return null;
  try {
    if (realpathSync(root) !== root) return null;
    const gitDir = resolve(root, ".git");
    if (!lstatSync(gitDir).isDirectory() || realpathSync(gitDir) !== gitDir) return null;
    const config = resolve(gitDir, "config");
    if (!lstatSync(config).isFile() || realpathSync(config) !== config) return null;
    // These Git settings can invoke helpers or redirect a seemingly read-only
    // command. No config values or credentials enter the audit log.
    if (Object.keys(process.env).some(key =>
      /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|EXTERNAL_DIFF|DIFF_OPTS|CONFIG(?:_.*)?|EXEC_PATH|ATTR_SOURCE|PAGER)$/.test(key))) return null;
    const keys = spawnSync("git", ["--no-pager", "-C", root, "config", "--name-only", "--list"], {
      cwd: root, encoding: "utf8", timeout: 1000, maxBuffer: 65536, stdio: ["ignore", "pipe", "ignore"]
    });
    if (keys.error || keys.status !== 0 || typeof keys.stdout !== "string") return null;
    if (keys.stdout.split(/\r?\n/).some(key =>
      /^(?:include(?:if)?\.|filter\.|pager\.|diff\.external$|diff\..+\.(?:command|textconv)$|core\.(?:fsmonitor|worktree|hookspath|pager|attributesfile)$)/i.test(key))) return null;
    for (const file of diff?.[2]?.split(" ") ?? []) {
      if (file.startsWith("/") || file.split("/").some(part => !part || part === "." || part === ".." ||
          part.startsWith(".") || part.startsWith("-"))) return null;
      const absolute = resolve(root, file);
      const info = lstatSync(absolute);
      if (!isWithinProject(absolute, root) || !info.isFile() || info.isSymbolicLink() ||
          realpathSync(absolute) !== absolute) return null;
    }
  } catch { return null; }
  return { verdict: "auto", category: "inspection", reason: "Inspección Git del Tester automático: comando nativo exacto, raíz y rutas verificadas; solo esta operación." };
}

function assessAutomaticTesterVerification(command: string, input: Record<string, unknown>, root: string): AuditorAssessment | null {
  if (input.workdir !== root || (input.cwd !== undefined && input.cwd !== root) ||
      input.env !== undefined || input.environment !== undefined || requestsSandboxBypass(input)) return null;
  if (!/^(?:npm test|node --test(?: --experimental-test-coverage)?)(?: 2>&1)?$/.test(command)) return null;
  if (!assessScopedTestCommand("npm test", root, root, "")) return null;
  try {
    const manifest = resolve(root, "package.json");
    const info = lstatSync(manifest);
    if (!info.isFile() || info.isSymbolicLink() || realpathSync(manifest) !== manifest || info.size > 256 * 1024) return null;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    if (pkg.scripts?.test !== "node --test" || pkg.scripts?.pretest || pkg.scripts?.posttest || pkg.workspaces) return null;
    try { lstatSync(resolve(root, ".npmrc")); return null; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null; }
  } catch { return null; }
  return { verdict: "auto", category: "test", reason: "Prueba local del Tester automático: comando nativo exacto, raíz canónica y script node --test comprobados. Solo esta operación." };
}

/** Narrow diagnostics available to automatic Tester without test execution authority. */
function routineInspection(command:string,input:Record<string,unknown>,root:string):AuditorAssessment|null{
  if(input.workdir!==root||(input.cwd!==undefined&&input.cwd!==root)||input.env!==undefined||input.environment!==undefined||requestsSandboxBypass(input))return null;
  try{if(realpathSync(root)!==root||!lstatSync(root).isDirectory())return null;}catch{return null;}
  // npm diagnostics only: no arbitrary config keys, install, lifecycle scripts,
  // overrides, workspace selectors or provider-suggested globs.
  const npmInspection = /^(?:npm ls --depth=0|npm config get omit)$/.test(command) && (()=>{
    try {
      const manifest=resolve(root,"package.json"), st=lstatSync(manifest);
      if(!st.isFile()||realpathSync(manifest)!==manifest||st.size>256*1024)return false;
      const pkg=JSON.parse(readFileSync(manifest,"utf8"));
      if(!pkg||typeof pkg!=="object"||Array.isArray(pkg)||pkg.workspaces)return false;
      try{lstatSync(resolve(root,".npmrc"));return false;}catch(e){return (e as NodeJS.ErrnoException).code==="ENOENT";}
    }catch{return false;}
  })();
  // Resolve a system executable alias, not an arbitrary user file or secret.
  const executableAlias = /^readlink -f (\/usr\/bin\/[A-Za-z0-9][A-Za-z0-9_.+-]*)$/.exec(command);
  const systemLink = executableAlias && (()=>{
    try {
      const alias=executableAlias[1]!, target=realpathSync(alias), st=lstatSync(target);
      return lstatSync(alias).uid===0 && /^\/(?:usr|opt)\/[A-Za-z0-9_./+-]+$/.test(target) &&
        !isSensitiveFilesystemPath(target) && st.uid===0 && st.isFile() &&
        (st.mode&0o022)===0 && (st.mode&0o111)!==0;
    }catch{return false;}
  })();
  if(npmInspection||systemLink||assessCatalogDiagnostic(command,root,root)||/^printenv (?:DISPLAY|WAYLAND_DISPLAY|XDG_SESSION_TYPE)$/.test(command)||
    /^node -e "process\.exit\([0-9]\)"$/.test(command)||
    assessAutomaticTesterGitInspection(command,input,root))
    return {verdict:"auto",category:"inspection",reason:"Diagnóstico concreto y raíz canónica verificados; solo esta llamada."};
  return null;
}
function scriptModeChange(command:string,input:Record<string,unknown>,root:string):boolean{
  if(input.workdir!==root||(input.cwd!==undefined&&input.cwd!==root)||input.env!==undefined||input.environment!==undefined||requestsSandboxBypass(input))return false;
  const m=/^chmod \+x ((?:scripts|tools)\/[A-Za-z0-9_./-]+\.sh(?: (?:scripts|tools)\/[A-Za-z0-9_./-]+\.sh){0,15})$/.exec(command);
  if(!m)return false;
  try{
    return realpathSync(root)===root&&m[1]!.split(" ").every(path=>{
      if(path.split("/").some(p=>p.startsWith(".")||p.startsWith("-")||!p)||isSensitiveFilesystemPath(path))return false;
      const p=resolve(root,path),st=lstatSync(p);
      return st.isFile()&&st.nlink===1&&realpathSync(p)===p&&st.uid===process.getuid?.()&&(st.mode&0o7022)===0;
    });
  }catch{return false;}
}

/**
 * Called for every permission request, using the engine's *actual* tool input.
 * Do not treat provider-suggested wildcard resources/save globs as authorization.
 */
export function assessAuditorTool(request: AuditorToolRequest): AuditorAssessment {
  const input = object(request.input);
  const tool = request.toolName;
  const shell = getShellCommand(tool, input);
  if (shell !== null && isProtectedShellCommand(shell)) {
    return { verdict: "block", category: "high-risk",
      reason: "Operación de terminación/destrucción o control de servicio: no hay prueba de que el proceso pertenezca al agente. El Auditor la bloqueó." };
  }
  if (shell !== null && /^git config (?:--global|--system)(?: |$)/.test(shell.trim())) {
    return { verdict: "block", category: "high-risk", reason: "Configuración Git global o del sistema: puede exponer credenciales. Usa consultas acotadas del proyecto." };
  }
  if (requestsSandboxBypass(input)) {
    return { verdict: "block", category: "high-risk",
      reason: "La solicitud intenta desactivar el sandbox. Repite la operación sin dangerouslyDisableSandbox; el Auditor no autoriza esta excepción." };
  }
  if(shell!==null&&(request.permissionProfile==="workspace-write"||request.permissionProfile==="approval-required"&&request.automaticTesterInspection)){
    const verified=routineInspection(shell,input,request.projectPath);
    if(verified)return verified;
  }
  if(shell!==null&&(request.permissionProfile==="workspace-write"||request.permissionProfile==="approval-required"&&request.automaticTesterCatalog)&&assessSessionDiagnostic(shell,request.projectPath,input,request.roundInstructions??"",request.capabilityScope??""))
    return {verdict:"auto",category:"test",reason:"Diagnóstico de sesión/prompt autorizado por la ronda, script auditado por huella y rutas privadas verificadas."};
  if(shell!==null&&(request.permissionProfile==="workspace-write"||request.permissionProfile==="approval-required"&&request.automaticTesterCatalog)&&
    assessProjectTest(shell,request.projectPath,input,request.roundInstructions??"",request.capabilityScope??""))
    return {verdict:"auto",category:"test",reason:"Script concreto del manifiesto autorizado por la ronda o su suite; ejecuta código del proyecto."};
  if(shell!==null&&request.permissionProfile==="workspace-write"&&dependencyAuthorized(shell,request.projectPath,input,request.capabilityScope??""))
    return {verdict:"auto",category:"workspace",reason:"Instalación npm ci autorizada expresamente en esta ronda, lockfile verificado y scripts deshabilitados."};
  if(shell!==null&&request.permissionProfile==="workspace-write"&&scriptModeChange(shell,input,request.projectPath))
    return {verdict:"auto",category:"workspace",reason:"Permiso de ejecución de scripts físicos propios dentro del proyecto."};
  if(request.permissionProfile==="approval-required"&&request.automaticTesterCatalog&&shell!==null&&
    assessCatalogTest(shell,request.projectPath,input,request.roundInstructions??"",request.capabilityScope??""))
    return {verdict:"auto",category:"test",reason:"Prueba o build exacto autorizado en esta ronda; manifiesto, raíz y llamada nativa comprobados. Ejecuta código del proyecto."};
  if (request.permissionProfile === "approval-required" && request.automaticTesterVerification && shell !== null) {
    const verified = assessAutomaticTesterGitInspection(shell, input, request.projectPath) ?? assessAutomaticTesterVerification(shell, input, request.projectPath);
    if (verified) return verified;
  }
  if (request.permissionProfile !== "workspace-write") {
    return { verdict: "human", category: "unknown",
      reason: "El perfil de permisos del agente no permite ampliar automáticamente su alcance." };
  }
  if (shell !== null) {
    const workdir = input.workdir ?? input.cwd;
    if (workdir !== undefined && (typeof workdir !== "string" ||
        !isWithinProject(workdir, request.projectPath))) {
      return { verdict: "human", category: "high-risk", reason: "El comando solicita trabajar fuera del proyecto." };
    }
    if (input.env !== undefined || input.environment !== undefined) return { verdict: "human", category: "high-risk", reason: "El comando solicita alterar el entorno de ejecución." };
    if(diagnosticCandidate(shell)){
      const help=assessCatalogDiagnostic(shell,request.projectPath,typeof workdir==="string"?workdir:undefined);
      if(help && (input.workdir===undefined||input.workdir===request.projectPath) &&
          (input.cwd===undefined||input.cwd===request.projectPath))
        return {verdict:"auto",category:"inspection",reason:"Diagnóstico del catálogo: ejecutable instalado y raíz comprobados."};
      return {verdict:"human",category:"unknown",reason:"El diagnóstico exige comprobar el ejecutable instalado y la raíz canónica."};
    }
    if(assessCatalogTest(shell,request.projectPath,{...input,workdir},request.roundInstructions??"",request.capabilityScope??""))
      return {verdict:"auto",category:"test",reason:"Prueba o build exacto del catálogo, autorizado para esta ronda."};
    const diagnostic = assessScopedTestCommand(shell, request.projectPath, typeof workdir === "string" ? workdir : undefined, request.capabilityScope ?? request.roundInstructions) ?? assessCapabilityCommand(shell, request.projectPath, typeof workdir === "string" ? workdir : undefined, request.capabilityScope ?? request.roundInstructions) ?? assessDiagnosticCommand(shell, request.projectPath, typeof workdir === "string" ? workdir : undefined, request.roundInstructions) ?? assessIndependentDiagnostic(shell, request.projectPath);
    if (diagnostic) return { verdict: "auto", category: diagnostic.category,
      reason: "Diagnóstico acotado del proyecto con directorio y comando verificados." };
    const gradle = (workdir === undefined || resolve(request.projectPath, String(workdir)) === request.projectPath) && isSafeGradleVerification(shell, request.projectPath);
    if (gradle || isSafeShell(shell) || isSafeGitInspectionChain(shell, request.projectPath, typeof workdir === "string" ? resolve(request.projectPath, workdir) : undefined) || (isGitWorkflowInspection(shell.trim(), request.projectPath) && (!isContextualGitInspection(shell.trim()) || (workdir !== undefined && resolve(request.projectPath, String(workdir)) === request.projectPath && input.env === undefined && input.environment === undefined)))) {
      return { verdict: "auto", category: gradle || /npm run|smoke-test/.test(shell) ? "test" : "inspection",
        reason: gradle && /\| tail /.test(shell) && !shell.includes("PIPESTATUS[0]")
          ? "Verificación Gradle con salida acotada; el código de salida del filtro no acredita éxito de Gradle. Contrasta JUnit y BUILD SUCCESSFUL/FAILED."
          : "Comando exacto de comprobación autorizado por lista conservadora." };
    }
    return { verdict: "human", category: "unknown",
      reason: "Comando shell no incluido en la lista segura; requiere valoración humana." };
  }
  if (tool.startsWith("playwright_browser_")) return checkBrowserAction(tool, input, request.projectPath);
  if (tool === "BashOutput") {
    return { verdict: "auto", category: "inspection", reason: "Lectura del resultado de un comando ya iniciado." };
  }
  return { verdict: "human", category: "unknown",
    reason: "Herramienta no identificada como operación segura; requiere autorización humana." };
}

export function assessOpenCodePermission(
  request: Record<string, unknown>, projectPath: string,
  permissionProfile: AuditorToolRequest["permissionProfile"],
  authority?: GitRoundAuthority, nativeInput: Record<string, unknown> | null = null
): AuditorAssessment {
  const tool = String(request.action ?? request.permission ?? "");
  const metadata = object(request.metadata);
  const input = object(metadata.input);
  if (requestsSandboxBypass(input) || requestsSandboxBypass(metadata) || requestsSandboxBypass(request) || requestsSandboxBypass(nativeInput)) {
    return { verdict: "block", category: "high-risk", reason: "No se autoriza desactivar el sandbox." };
  }
  if(tool==="shell"){
    const command=nativeInput?.command;
    if([command,input.command,metadata.command,request.command,...(Array.isArray(request.resources)?request.resources:[])].some(v=>typeof v==="string"&&isProtectedShellCommand(v)))
      return {verdict:"block",category:"high-risk",reason:"Operación destructiva o control crítico: no autorizable automáticamente."};
    const exact=!!nativeInput&&typeof command==="string"&&Array.isArray(request.resources)&&request.resources.length===1&&request.resources[0]===command&&
      [request,metadata,input,nativeInput].every(r=>r.env===undefined&&r.environment===undefined&&(r.command===undefined||r.command===command)&&
        (r.workdir===undefined||r.workdir===projectPath)&&(r.cwd===undefined||r.cwd===projectPath));
    if(exact&&nativeInput&&typeof command==="string"){
      if(permissionProfile==="workspace-write"||permissionProfile==="approval-required"&&authority?.agentId==="tester"&&authority.automaticTesterInspection===true){
        const verified=routineInspection(command,nativeInput,projectPath);if(verified)return verified;
      }
      if((permissionProfile==="workspace-write"||permissionProfile==="approval-required"&&authority?.agentId==="tester"&&authority.automaticTesterCatalog===true)&&assessSessionDiagnostic(command,projectPath,nativeInput,authority?.instructions??"",authority?.capabilityScope??""))
        return {verdict:"auto",category:"test",reason:"Diagnóstico de sesión/prompt autorizado por la ronda, script auditado por huella y rutas privadas verificadas."};
      if((permissionProfile==="workspace-write"||permissionProfile==="approval-required"&&authority?.agentId==="tester"&&authority.automaticTesterCatalog===true)&&
        assessProjectTest(command,projectPath,nativeInput,authority?.instructions??"",authority?.capabilityScope??""))
        return {verdict:"auto",category:"test",reason:"Script concreto del manifiesto autorizado por la ronda o su suite; ejecuta código del proyecto."};
      if(permissionProfile==="workspace-write"&&authority?.agentId==="implementer"&&dependencyAuthorized(command,projectPath,nativeInput,authority.capabilityScope??""))
        return {verdict:"auto",category:"workspace",reason:"Instalación npm ci autorizada expresamente en esta ronda, lockfile verificado y scripts deshabilitados."};
      if(permissionProfile==="workspace-write"&&scriptModeChange(command,nativeInput,projectPath))
        return {verdict:"auto",category:"workspace",reason:"Permiso de ejecución de scripts físicos propios dentro del proyecto."};
    }
  }
  // Require full native evidence for this new capability even if a legacy
  // caller does not explicitly request native evidence. Never grant from
  // provider-suggested save globs or metadata alone.
  if(tool==="shell" && (typeof nativeInput?.command==="string"&&diagnosticCandidate(nativeInput.command) ||
      typeof input.command==="string"&&diagnosticCandidate(input.command) ||
      Array.isArray(request.resources)&&request.resources.some(r=>typeof r==="string"&&diagnosticCandidate(r)))){
    const command=nativeInput?.command;
    if([command,input.command,metadata.command,request.command,
        ...(Array.isArray(request.resources)?request.resources:[])].some(
          value=>typeof value==="string"&&isProtectedShellCommand(value)))
      return {verdict:"block",category:"high-risk",reason:"La solicitud contiene una operación destructiva o de control crítico."};
    // Preserve the one legacy dual-version recipe, without permitting
    // arbitrary compositions of new catalogue commands.
    const legacy=typeof command==="string"&&Array.isArray(request.resources)&&request.resources.length===4&&
      request.resources[1]==='echo "opencode_rc=$?"'&&request.resources[3]==='echo "claude_rc=$?"'&&
      command===request.resources.join("; ")&&assessIndependentDiagnostic(command,projectPath);
    if(legacy && permissionProfile==="workspace-write"&&nativeInput?.workdir===projectPath&&
      typeof command==="string"&&Array.isArray(request.resources)&&matchDiagnosticResources(request.resources,legacy.resources)&&
      [request,metadata,input,nativeInput].every(r=>r.env===undefined&&r.environment===undefined&&
        (r.command===undefined||r.command===command)&&(r.workdir===undefined||r.workdir===projectPath)&&(r.cwd===undefined||r.cwd===projectPath))&&
      [legacy.resources[0]!,legacy.resources[2]!].every(c=>assessCatalogDiagnostic(c,projectPath,projectPath)))
      return {verdict:"auto",category:"inspection",reason:"Receta histórica de versiones de ambos motores, íntegramente verificada."};
    const valid=permissionProfile==="workspace-write" && typeof command==="string" &&
      nativeInput!==null && !isProtectedShellCommand(command) &&
      assessCatalogDiagnostic(command,projectPath,typeof nativeInput.workdir==="string"?nativeInput.workdir:undefined)!==null &&
      Array.isArray(request.resources) && request.resources.length===1 && request.resources[0]===command &&
      [request,metadata,input,nativeInput].every(r=>
        r.env===undefined&&r.environment===undefined&&
        (r.command===undefined||r.command===command)&&
        (r.workdir===undefined||r.workdir===projectPath)&&
        (r.cwd===undefined||r.cwd===projectPath));
    if(valid) return {verdict:"auto",category:"inspection",reason:"Diagnóstico del catálogo: ejecutable instalado, llamada nativa y raíz comprobadas; solo esta operación."};
    return {verdict:"human",category:"unknown",reason:"El diagnóstico requiere perfil compatible, llamada nativa exacta, ejecutable instalado y raíz canónica."};
  }
  const newTest=(c:unknown):boolean=>typeof c==="string"&&c!=="npm test"&&catalogTestCandidate(c)&&
    (permissionProfile!=="workspace-write"||["npm run build","python3 -m unittest discover","./mvnw -o test"].includes(c));
  if(tool==="shell"&&(newTest(nativeInput?.command)||newTest(input.command)||
      Array.isArray(request.resources)&&request.resources.some(newTest))){
    const command=nativeInput?.command;
    if([command,input.command,metadata.command,request.command,...(Array.isArray(request.resources)?request.resources:[])].some(v=>typeof v==="string"&&isProtectedShellCommand(v)))
      return {verdict:"block",category:"high-risk",reason:"La solicitud contiene una operación destructiva o de control crítico."};
    if(nativeInput&&typeof command==="string"&&catalogTestCandidate(command)&&
      (permissionProfile==="workspace-write" || permissionProfile==="approval-required"&&authority?.agentId==="tester"&&authority.automaticTesterCatalog===true&&authority.requireNativeShellEvidence===true) &&
      assessCatalogTest(command,projectPath,nativeInput,authority?.instructions??"",authority?.capabilityScope??"") &&
      Array.isArray(request.resources)&&request.resources.length===1&&request.resources[0]===command &&
      [request,metadata,input,nativeInput].every(r=>r.env===undefined&&r.environment===undefined&&
        (r.command===undefined||r.command===command)&&(r.workdir===undefined||r.workdir===projectPath)&&(r.cwd===undefined||r.cwd===projectPath)))
      return {verdict:"auto",category:"test",reason:"Prueba o build exacto del catálogo autorizado en esta ronda; ejecuta código del proyecto."};
    return {verdict:"human",category:"unknown",reason:"La nueva capacidad de pruebas requiere autorización explícita de la ronda, perfil compatible, raíz y llamada nativa exacta."};
  }
  if (tool === "shell" && permissionProfile === "approval-required" &&
      authority?.agentId === "tester" && authority.automaticTesterVerification === true &&
      authority.requireNativeShellEvidence === true && nativeInput && typeof nativeInput.command === "string" &&
      !isProtectedShellCommand(nativeInput.command) &&
      (typeof input.command !== "string" || input.command === nativeInput.command)) {
    const resources = Array.isArray(request.resources) && request.resources.every((r): r is string => typeof r === "string") ? request.resources : [];
    const expected = nativeSegmentResources(nativeInput.command);
    if (expected && matchDiagnosticResources(resources, expected)) {
      const verified = assessAutomaticTesterGitInspection(nativeInput.command, nativeInput, projectPath) ?? assessAutomaticTesterVerification(nativeInput.command, nativeInput, projectPath);
      if (verified) return verified;
    }
  }
  if (tool === "shell" && permissionProfile === "workspace-write" &&
      Array.isArray(request.resources) && request.resources.every((r): r is string => typeof r === "string") &&
      nativeInput && typeof nativeInput.command === "string" && (nativeInput.workdir === undefined || nativeInput.workdir === projectPath) &&
      (nativeInput.cwd === undefined || nativeInput.cwd === projectPath) &&
      nativeInput.env === undefined && nativeInput.environment === undefined &&
      !isProtectedShellCommand(nativeInput.command)) {
    const diagnostic = assessDiagnosticCommand(nativeInput.command, projectPath, nativeInput.workdir === projectPath ? projectPath : undefined, authority?.instructions) ?? assessIndependentDiagnostic(nativeInput.command, projectPath);
    const capability = assessScopedTestCommand(nativeInput.command, projectPath, nativeInput.workdir === projectPath ? projectPath : undefined, authority?.capabilityScope ?? authority?.instructions) ?? assessCapabilityCommand(nativeInput.command, projectPath, nativeInput.workdir === projectPath ? projectPath : undefined, authority?.capabilityScope ?? authority?.instructions);
    if (capability && matchDiagnosticResources(request.resources, capability.resources))
      return { verdict: "auto", category: capability.category, reason: "Capacidades de lectura verificadas: alcance de ronda, comando nativo completo y recursos sin comodines." };
    if (diagnostic && matchDiagnosticResources(request.resources, diagnostic.resources))
      return { verdict: "auto", category: diagnostic.category, reason: "Diagnóstico concreto verificado contra la llamada nativa; no se conceden comodines." };
  }
  if (tool === "shell" && permissionProfile === "workspace-write" && Array.isArray(request.resources) &&
      request.resources.length > 0 && request.resources.length <= 12 &&
      request.resources.every((r): r is string => typeof r === "string" && r.length > 0 && r.length <= 6500)) {
    if (assessAuthorizedGitWorkflow(request.resources, projectPath, authority, nativeInput,
        (value) => !isProtectedShellCommand(value) && isSafeShell(value) && /^(?:git |echo )/.test(value))) {
      return { verdict: "auto", category: "workspace", reason: "Operación Git concreta autorizada expresamente en esta ronda por el usuario; archivos, comando nativo y destino comprobados." };
    }
  }
  if (tool === "shell" && authority?.requireNativeShellEvidence) {
    if (!nativeInput || typeof nativeInput.command !== "string") return { verdict: "human", category: "unknown", reason: "Falta la llamada nativa completa del motor; no se autoriza por patrones." };
    if (isProtectedShellCommand(nativeInput.command)) return { verdict: "block", category: "high-risk", reason: "La llamada nativa contiene una operación destructiva o de control crítico." };
    const actual = Array.isArray(request.resources) && request.resources.every((x): x is string => typeof x === "string") ? request.resources : [];
    const expected = nativeSegmentResources(nativeInput.command);
    if (!expected || !matchDiagnosticResources(actual, expected) ||
        nativeInput.workdir !== projectPath || (nativeInput.cwd !== undefined && nativeInput.cwd !== projectPath) ||
        nativeInput.env !== undefined || nativeInput.environment !== undefined) {
      return { verdict: "human", category: "unknown", reason: "La operación nativa no coincide íntegramente con sus recursos o directorio autorizado." };
    }
    if (typeof input.command === "string" && input.command !== nativeInput.command) return { verdict: "human", category: "unknown", reason: "El comando de metadatos no coincide con el nativo." };
  }
  if (tool === "shell" && typeof input.command !== "string") {
    // OpenCode 2.1 supplies a *segmented* resources list for shell permissions,
    // e.g. ["npm run check"] or ["git status --porcelain", "git diff --stat"].
    // Do not confuse provider-proposed save patterns with executable commands.
    const resources = Array.isArray(request.resources) ? request.resources : [];
    if (!resources.length || resources.length > 12 ||
        !resources.every((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 1200)) {
      return { verdict: "human", category: "unknown", reason: "OpenCode no describió todos los segmentos del comando." };
    }
    if (resources.some((resource) => isProtectedShellCommand(resource))) {
      return { verdict: "block", category: "high-risk",
        reason: "Segmento de shell destructivo o de terminación de procesos. Requiere revisión humana, nunca autoaprobación." };
    }
    const workdir = input.workdir ?? input.cwd ?? metadata.workdir ?? metadata.cwd;
    if (workdir !== undefined && (typeof workdir !== "string" || !isWithinProject(workdir, projectPath))) {
      return { verdict: "human", category: "high-risk", reason: "El comando solicita trabajar fuera del proyecto." };
    }
    if (resources.some(resource => /^git config (?:--global|--system)(?: |$)/.test(resource))) {
      return { verdict: "block", category: "high-risk", reason: "Configuración Git global o del sistema: puede exponer credenciales. Usa consultas acotadas del proyecto." };
    }
    const remoteInspection = resources.some(resource => /(?:^| && |; |timeout \d+ )git (?:config|remote|ls-remote|fetch)(?: |$)/.test(resource));
    if (remoteInspection && (!nativeInput || nativeInput.workdir !== projectPath ||
        (nativeInput.cwd !== undefined && nativeInput.cwd !== projectPath) || nativeInput.env !== undefined || nativeInput.environment !== undefined ||
        typeof nativeInput.command !== "string" || !nativeGitCommandMatches(nativeInput.command, resources))) {
      return { verdict: "human", category: "unknown", reason: "La consulta de configuración o remoto exige verificar el comando nativo y la raíz real del proyecto." };
    }
    const gradle = (workdir === undefined || resolve(projectPath, String(workdir)) === projectPath)
      && resources.some((resource) => isSafeGradleVerification(resource, projectPath));
    if (permissionProfile === "workspace-write" && resources.every((resource) => isSafeShell(resource) || isSafeGitInspectionChain(resource, projectPath, remoteInspection ? projectPath : undefined) || isGitWorkflowInspection(resource, projectPath) ||
        (gradle && isSafeGradleVerification(resource, projectPath)))) {
      return { verdict: "auto", category: gradle || resources.some((r) => /npm run|smoke-test/.test(r)) ? "test" : "inspection",
        reason: "Todos los segmentos concretos del shell coinciden con comandos de lectura/pruebas autorizados." };
    }
    return { verdict: "human", category: "unknown",
      reason: resources.length===1 && !/[;&|]/.test(resources[0]!) ?
        "Operación concreta no incluida en la política automática. Requiere autorización puntual; no es necesario dividir ni repetir el comando." :
        "Uno o más segmentos no son operaciones permitidas por la lista conservadora. Divide la operación en comandos independientes y solicita cada uno por separado; utiliza el código de salida nativo de la herramienta. La batería completa de pruebas debe ejecutarse como comando independiente y verificable." };
  }
  if (!tool) return { verdict: "human", category: "unknown", reason: "Acción sin nombre." };
  return assessAuditorTool({ engine: "opencode", toolName: tool,
    input: tool === "shell" && authority?.requireNativeShellEvidence && nativeInput ? nativeInput : input,
    projectPath, permissionProfile, roundInstructions: authority?.instructions,
    capabilityScope: authority?.capabilityScope });
}
