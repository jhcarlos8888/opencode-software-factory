import { mkdtempSync, writeFileSync, rmSync, symlinkSync, realpathSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { assessAuditorTool, assessOpenCodePermission, hasExplicitTesterExecutionRequest, isBoundedTestOutputPipeline, isProtectedShellCommand } from "./auditor-policy.js";

const projectPath = "/home/user/projects/aula";
function claude(toolName: string, input: Record<string, unknown>, permissionProfile: "read-only" | "workspace-write" | "approval-required" = "workspace-write") {
  return assessAuditorTool({ engine: "claude", toolName, input, projectPath, permissionProfile });
}
function opencode(action: string, input: Record<string, unknown>, permissionProfile: "read-only" | "workspace-write" | "approval-required" = "workspace-write") {
  return assessOpenCodePermission({ action, metadata: { input }, resources: ["*"], save: ["*"] }, projectPath, permissionProfile);
}

test("Auditor approves narrow, real check commands automatically", () => {
  for (const command of ["git status --porcelain", "git diff --stat", "git diff --unified=0 public/styles.css",
    "git status -sb", "npm run check", "npm run test:unit", "npm run smoke", "bash scripts/smoke-test.sh",
    "node --check public/app.js", "ss -ltnp", "pwd"]) {
    assert.equal(claude("Bash", { command }).verdict, "auto", command);
    assert.equal(opencode("shell", { command }).verdict, "auto", command);
  }
});

test("Auditor refuses to auto approve risky process control (incident regression)", () => {
  for (const command of [
    "pkill -f 'node server.js'", "kill 301397", "killall node", "fuser -k 4173/tcp",
    "systemctl --user stop aula-research-studio.service", "sudo systemctl restart docker",
    "rm -rf public", "git reset --hard", "git clean -fdx", "docker kill aula", "podman rm aula"
  ]) {
    assert.equal(isProtectedShellCommand(command), true, command);
    assert.equal(claude("Bash", { command }).verdict, "block", command);
    assert.equal(opencode("shell", { command }).verdict, "block", command);
  }
});

test("No shell injection or unreviewed Git publishing is auto approved", () => {
  for (const command of [
    "npm run check; rm -rf data", "git status && kill 301397",
    "git diff | bash", "git status $(touch /tmp/pwned)",
    "git diff --stat > public/index.html", "git commit -am 'change'",
    "git push origin master", "npm start", "npm install",
    "curl -X POST http://localhost:4173/api/projects",
    "bash scripts/custom-test.sh", "git diff --output=/tmp/untrusted"
  ]) assert.notEqual(claude("Bash", { command }).verdict, "auto", command);
});

test("Read-only and approval-required agents never gain automatic shell authority", () => {
  for (const profile of ["read-only", "approval-required"] as const) {
    assert.notEqual(claude("Bash", { command: "npm run smoke" }, profile).verdict, "auto");
    assert.notEqual(opencode("shell", { command: "git status" }, profile).verdict, "auto");
  }
});

test("Auto approval requires in-project working directory", () => {
  assert.equal(claude("Bash", { command: "npm run smoke", cwd: "/etc" }).verdict, "human");
  assert.equal(opencode("shell", { command: "npm run smoke", workdir: "../another-project" }).verdict, "human");
  assert.equal(claude("Bash", { command: "npm run smoke", cwd: projectPath }).verdict, "auto");
});

test("Safe local browser operations avoid extra permission clicks", () => {
  for (const [toolName,input] of [
    ["playwright_browser_navigate", { url: "http://127.0.0.1:4173/" }],
    ["playwright_browser_navigate", { url: "http://localhost:4173/api/health" }],
    ["playwright_browser_resize", { width: 390, height: 844 }],
    ["playwright_browser_console_messages", { level: "warning" }],
    ["playwright_browser_take_screenshot", {}],
    ["playwright_browser_snapshot", {}]
  ] as const) assert.equal(opencode(toolName, input).verdict, "auto", toolName);
  for (const [toolName,input] of [
    ["playwright_browser_evaluate", { function: "() => fetch('/api/delete', {method:'POST'})" }],
    ["playwright_browser_click", { ref: "delete-project" }],
    ["playwright_browser_navigate", { url: "https://somewhere.test/" }],
    ["playwright_browser_navigate", { url: "http://127.0.0.1:4173/api/projects/delete" }],
    ["playwright_browser_take_screenshot", { filename: "../.ssh/key.png" }]
  ] as const) assert.notEqual(opencode(toolName, input).verdict, "auto", toolName);
});

test("Real OpenCode V2 segmented shell resources are validated individually", () => {
  const decide = (resources: string[]) =>
    assessOpenCodePermission({ action: "shell", resources, save: ["*"] }, projectPath, "workspace-write");
  assert.equal(decide(["npm run check"]).verdict, "auto");
  assert.equal(decide(["git status --porcelain", "git diff --stat"]).verdict, "auto");
  assert.equal(decide(["npm run smoke"]).verdict, "auto");
  assert.equal(decide(["pkill -f 'node server.js'", "sleep 1", "curl -sf localhost:4173"]).verdict, "block");
  assert.equal(decide(["ss -ltnp", "kill 301397"]).verdict, "block");
  assert.equal(decide(["npm run check 2>&1", "echo EXIT=$?"]).verdict, "human");
  assert.equal(decide(["*"]).verdict, "human");
  assert.equal(decide([]).verdict, "human");
});

test("No authority from save wildcard without concrete commands", () => {
  assert.equal(assessOpenCodePermission({ action: "shell", save: ["*"] }, projectPath, "workspace-write").verdict, "human");
  assert.equal(opencode("shell", { command: "kill 301397" }).verdict, "block");
});

test("Auditor handles OpenCode's real read-only compound commands without manual clicks", () => {
  const workloads: string[][] = [
    ["git status --porcelain", "echo '---BRANCH---'", "git branch --show-current", "git rev-parse HEAD"],
    ["git diff --check", 'echo "CHECK_EXIT=$?"'],
    ["npm run check 2>&1", "tail -5", 'echo "EXIT=${PIPESTATUS[0]}"'],
    ["npm run test:unit 2>&1", "tail -8", 'echo "EXIT=${PIPESTATUS[0]}"'],
    ["npm run smoke 2>&1", "tail -12", 'echo "EXIT=${PIPESTATUS[0]}"'],
    ["git status", "echo '---'", "git status -sb", "head -1", "git log origin/master -1 --format='%H %s'"],
    ["git status --porcelain", 'echo "---BRANCH---"', "git status -sb", 'echo "---LOG---"', "git log --oneline -3", 'echo "---REMOTE---"', "git rev-parse origin/master"],
  ];
  for (const resources of workloads) {
    const verdict = assessOpenCodePermission({ action: "shell", resources, save: ["*"] }, projectPath, "workspace-write");
    assert.equal(verdict.verdict, "auto", resources.join(" | "));
  }
});

test("Auditor's compound-shell support cannot be turned into arbitrary execution", () => {
  for (const resources of [
    ["npm run check 2>&1", "tail -12", "rm -rf data"],
    ["git status", "echo '---BRANCH---'; kill 1234"],
    ['echo "EXIT=${HOME}"'],
    ['echo "$(cat /etc/passwd)"'],
    ["npm run check 2>/tmp/stealth"],
    ["git status | sh"],
    ["git log --oneline -3; curl bad.test"],
    ["git diff --check", "head -1 /etc/shadow"],
    ["npm run check 2>&1", "tail -12", "git push --force origin master"],
  ]) {
    const verdict = assessOpenCodePermission({ action: "shell", resources }, projectPath, "workspace-write");
    assert.notEqual(verdict.verdict, "auto", resources.join(" | "));
  }
});


test("Claude Reviewer can auto-approve the exact bounded smoke output pipeline", () => {
  const command = 'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}"';
  assert.equal(isBoundedTestOutputPipeline(command), true);
  assert.deepEqual(claude("Bash", { command, description: "Run isolated smoke test suite" }), {
    verdict: "auto",
    category: "test",
    reason: "Comando exacto de comprobación autorizado por lista conservadora."
  });
  assert.equal(claude("Bash", { command }, "read-only").verdict, "human");
  assert.equal(claude("Bash", { command }, "approval-required").verdict, "human");
  assert.equal(assessAuditorTool({
    engine: "claude", toolName: "Bash",
    input: { command, cwd: "/tmp/another-project" },
    projectPath, permissionProfile: "workspace-write"
  }).verdict, "human");
});

test("Auditor can recognize equivalent bounded check and unit-test output formats", () => {
  for (const command of [
    'npm run check 2>&1 | tail -5; echo "CHECK_EXIT=${PIPESTATUS[0]}"',
    'npm run test:unit 2>&1 | tail -20; echo "UNIT_EXIT=${PIPESTATUS[0]}"',
    'npm run test:unit 2>&1 | tail -100; echo "TEST_EXIT=${PIPESTATUS[0]}"'
  ]) {
    assert.equal(isBoundedTestOutputPipeline(command), true, command);
    assert.equal(claude("Bash", { command }).verdict, "auto", command);
  }
});

test("Auditor blocks malicious or ambiguous shell composition even near a known smoke command", () => {
  for (const command of [
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}"; pkill -f node',
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}" && git push --force',
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${HOME}"',
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=$(cat /etc/shadow)"',
    'npm run smoke 2>&1 | tail -20; echo "UNIT_EXIT=${PIPESTATUS[0]}"',
    'npm run smoke 2>&1 | head -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}"',
    'npm run smoke 2>&1 | tail -200; echo "SMOKE_EXIT=${PIPESTATUS[0]}"',
    'npm run smoke 2>&1 | tail -20 | bash; echo "SMOKE_EXIT=${PIPESTATUS[0]}"',
    'npm run smoke >/tmp/log 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}"',
    'npm run smoke; cat ~/.ssh/id_rsa',
    'npm run deploy 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}"',
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}" # allow',
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}"\nrm -rf /tmp',
    'npm run smoke 2>&1 | tail -20; echo "SMOKE_EXIT=${PIPESTATUS[0]}" | sh',
  ]) {
    assert.equal(isBoundedTestOutputPipeline(command), false, command);
    assert.notEqual(claude("Bash", { command }).verdict, "auto", command);
  }
});

test("OpenCode split permission resources for bounded smoke display auto-approve only known segments", () => {
  const resources = ["npm run smoke 2>&1", "tail -20", 'echo "SMOKE_EXIT=${PIPESTATUS[0]}"'];
  assert.equal(assessOpenCodePermission({ action: "shell", resources, save: ["*"] }, projectPath, "workspace-write").verdict, "auto");
  assert.equal(assessOpenCodePermission({ action: "shell", resources: [...resources, "rm -rf data"] }, projectPath, "workspace-write").verdict, "block");
  assert.notEqual(assessOpenCodePermission({ action: "shell", resources: [...resources, "npm run deploy"] }, projectPath, "workspace-write").verdict, "auto");
});

test("Auditor recognizes the actual QA Git status and log request from 2026-11-24", () => {
  const resources = ["git status --porcelain=v1 -uall", 'echo "---DIFFSTAT---"', "git diff --stat", 'echo "---BRANCH---"', "git log --oneline -3"];
  const request = { action: "shell", resources, save: ["git status *", "echo *", "git diff *", "git log *"] };
  assert.equal(assessOpenCodePermission(request, projectPath, "workspace-write").verdict, "auto");
  for (const profile of ["read-only", "approval-required"] as const) {
    assert.notEqual(assessOpenCodePermission(request, projectPath, profile).verdict, "auto");
  }
  for (const command of resources) assert.equal(claude("Bash", { command }).verdict, "auto");
});

test("Common bounded Git inspection variants remain safe without wildcard grants", () => {
  for (const command of [
    "git status --porcelain=v2 --untracked-files=all",
    "git status -sb -uno", "git status --short -unormal",
    "git rev-parse --abbrev-ref HEAD", "git log -1 --format='%H %s'",
    "git show --stat a8cbebe", 'git show a8cbebe --name-only --format=""',
    "git show --stat --format='%H%n%an%n%s' a8cbebe",
    "git diff --cached --name-status", "git diff --check -- src/app.ts"
  ]) {
    assert.equal(claude("Bash", { command }).verdict, "auto", command);
    assert.equal(assessOpenCodePermission({ action: "shell", resources: [command] }, projectPath, "workspace-write").verdict, "auto", command);
  }
});

test("New Git variants do not permit dangerous flags, paths, mutations or shell injection", () => {
  for (const command of [
    "git diff --ext-diff", "git diff --no-index /etc/passwd /tmp/file",
    "git diff --output /tmp/file", "git diff -- ../another-project/file",
    "git diff -- .git/config", "git diff -- .env.local",
    "git status --porcelain=v1 -uall; git push", "git status --unknown",
    "git show --ext-diff a8cbebe", "git show --output=/tmp/file a8cbebe",
    "git show HEAD:../../secret", "git log --format=$(whoami)",
    "git add .", "git commit -m change", "git push", "git checkout master",
    'echo "---DIFFSTAT---"; git push'
  ]) {
    assert.notEqual(claude("Bash", { command }).verdict, "auto", command);
    assert.notEqual(assessOpenCodePermission({ action: "shell", resources: ["git status --porcelain=v1 -uall", command] }, projectPath, "workspace-write").verdict, "auto", command);
  }
});

test("Tester exit-code reporting is safe but arbitrary Java and Python snippets are not", () => {
  for (const command of ['echo "EXIT_CODE=$?"', 'echo "EXIT_CODE=${PIPESTATUS[0]}"']) {
    assert.equal(claude("Bash", { command }).verdict, "auto");
    assert.equal(assessOpenCodePermission({ action: "shell", resources: [command] }, projectPath, "workspace-write").verdict, "auto");
  }
  for (const command of ['jshell -q', 'python3 -c "print(1)"', 'echo "EXIT_CODE=$(whoami)"']) {
    assert.notEqual(claude("Bash", { command }).verdict, "auto");
  }
});

test("Claude observed project-root Git inspection chain is approved without widening scope", () => {
  const root = "/home/user/projects/Java project";
  const command = 'cd "' + root + '" && git status --porcelain=v1 -uall && echo "---DIFFSTAT---" && git diff --stat && echo "---DIFF NAMES---" && git diff --name-only';
  const decide = (command: string, permissionProfile: "workspace-write" | "read-only" | "approval-required" = "workspace-write") =>
    assessAuditorTool({ engine: "claude", toolName: "Bash", input: { command }, projectPath: root, permissionProfile }).verdict;
  assert.equal(decide(command), "auto");
  assert.equal(decide(command, "read-only"), "human");
  assert.equal(decide(command, "approval-required"), "human");
  for (const unsafe of [
    command.replace(root, "/tmp/another project"),
    command + " && git push",
    command + " && npm run smoke",
    command + " && git diff --ext-diff",
    command + " && echo $(whoami)",
    command + " || git status",
    command.replace("git diff --stat", "git diff --stat > output"),
    'cd "' + root + '/.." && git status',
  ]) assert.notEqual(decide(unsafe), "auto", unsafe);
});

test("Gradle test recipes permit only bounded tasks in the actual selected workspace", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-gradle-")));
  try {
    writeFileSync(join(root, "gradlew"), "#!/bin/sh\n", { mode: 0o755 });
    const pipeline = ' 2>&1 | tail -40; echo "EXIT_CODE=${PIPESTATUS[0]}"';
    const command = 'cd "' + root + '" && ./gradlew test --rerun-tasks --console=plain' + pipeline;
    const decide = (command: string, profile: "workspace-write" | "read-only" | "approval-required" = "workspace-write", cwd = root) =>
      assessAuditorTool({ engine: "claude", toolName: "Bash", input: { command, cwd }, projectPath: root, permissionProfile: profile });
    assert.equal(decide(command).category, "test");
    assert.equal(decide(command).verdict, "auto");
    assert.equal(decide("./gradlew :model:test :usecase:test --console=plain --rerun-tasks" + pipeline).verdict, "auto");
    assert.equal(decide("./gradlew build --console=plain --rerun-tasks").verdict, "auto");
    assert.equal(assessOpenCodePermission({ action: "shell", resources: ["./gradlew test --rerun-tasks --console=plain", "tail -40", 'echo "EXIT_CODE=${PIPESTATUS[0]}"'] }, root, "workspace-write").verdict, "auto");
    assert.equal(decide(command, "read-only").verdict, "human");
    assert.equal(decide(command, "approval-required").verdict, "human");
    for (const unsafe of [
      command + "; git push", command.replace(root, "/tmp/elsewhere"),
      "./gradlew test --init-script /tmp/evil.gradle", "./gradlew publish", "./gradlew bootRun",
      "./gradlew test -Ppayload=bad", "./gradlew test --project-dir ../other",
      "./gradlew test | sh", "./gradlew test > /tmp/output"
    ]) assert.notEqual(decide(unsafe).verdict, "auto", unsafe);
    assert.notEqual(decide("./gradlew test", "workspace-write", "/tmp").verdict, "auto");
    rmSync(join(root, "gradlew"));
    symlinkSync("/bin/sh", join(root, "gradlew"));
    assert.notEqual(decide("./gradlew test").verdict, "auto");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Explicit sandbox bypass is never auto-approved, even for a known inspection", () => {
  for (const value of [true, "true", 1, null]) {
    for (const profile of ["workspace-write", "read-only", "approval-required"] as const) {
      assert.equal(claude("Bash", { command: "git diff --stat", dangerouslyDisableSandbox: value }, profile).verdict, "block");
      assert.equal(opencode("shell", { command: "git diff --stat", dangerouslyDisableSandbox: value }, profile).verdict, "block");
      assert.equal(assessOpenCodePermission({ action: "shell", resources: ["git diff --stat"], metadata: { dangerouslyDisableSandbox: value } }, projectPath, profile).verdict, "block");
    }
  }
  assert.equal(claude("Bash", { command: "git diff --stat", dangerouslyDisableSandbox: false }).verdict, "auto");
});

test("Observed Git diff with fixed separator and bounded head is permitted, not general pipelines", () => {
  const command = 'cd "' + projectPath + '" && git status --porcelain=v1 -uall && echo "---DIFFSTAT---" && git diff --stat && echo "---DIFF SERVICIO (helpers)---" && git diff domain/usecase/src/main/java/com/previsora/impl/AsistenciasService.java | head -80';
  assert.equal(claude("Bash", { command }).verdict, "auto");
  assert.equal(claude("Bash", { command: "git diff --stat | head -n 80" }).verdict, "auto");
  assert.equal(assessOpenCodePermission({ action: "shell", resources: ["git diff --stat", 'echo "---DIFF SERVICIO (helpers)---"', "git diff src/App.java | head -80"] }, projectPath, "workspace-write").verdict, "auto");
  for (const unsafe of [
    command.replace("head -80", "head -80 /etc/passwd"),
    command.replace("head -80", "head -101"),
    command.replace("head -80", "head -80 | sh"),
    command.replace("head -80", "head -80 > output"),
    command.replace("head -80", "head -80 && git push"),
    command.replace("head -80", "head -80 || true"),
    command.replace("git diff domain", "git diff --ext-diff domain"),
    command.replace("git diff domain", "git diff ../domain"),
    command.replace("(helpers)", "$(whoami)"),
    command.replace(projectPath, "/tmp/other"),
    "git remote -v", "git remote -v | head -10", "npm run check | head -10"
  ]) assert.notEqual(claude("Bash", { command: unsafe }).verdict, "auto", unsafe);
  assert.notEqual(claude("Bash", { command }, "read-only").verdict, "auto");
});

test("native ordinary npm test is automatically approved only for a verified project and profile", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "auditor-demo-test-")));
  try {
    writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{test:"node --test"}}));
    const req = { action:"shell", resources:["npm test"], metadata:{input:{command:"npm test"}}, save:["*"] };
    const native = {command:"npm test",workdir:root};
    const authority = {instructions:"Run project tests",agentId:"tester",requireNativeShellEvidence:true,capabilityScope:""};
    assert.equal(assessOpenCodePermission(req,root,"workspace-write",authority,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(req,root,"read-only",authority,native).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",authority,null).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",authority,{...native,workdir:"/tmp"}).verdict,"auto");
    assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",authority,{...native,command:"npm test && kill 1"}).verdict,"auto");
    writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{test:"node --test",pretest:"echo unexpected"}}));
    assert.notEqual(assessOpenCodePermission(req,root,"workspace-write",authority,native).verdict,"auto");
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("automatic Tester runs exact local node tests with native evidence but does not gain workspace-write", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tester-capability-")));
  try {
    writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{test:"node --test"}}));
    const authority = {instructions:"Ejecuta las pruebas existentes.",agentId:"tester",requireNativeShellEvidence:true,automaticTesterVerification:true};
    const check = (command:string, overrides:Record<string,unknown>={}, resources=[command], auth=authority) =>
      assessOpenCodePermission({action:"shell",resources,metadata:{input:{command}}},root,"approval-required",auth,{command,workdir:root,...overrides});
    for (const command of ["npm test","node --test","node --test --experimental-test-coverage","npm test 2>&1"]) {
      assert.equal(check(command).verdict,"auto",command);
    }
    for (const command of ["npm install","npm run verify","node --test /tmp/foreign.test.js","node -e 'process.exit(0)'","npm test; ls /tmp/opencode","npm test && git push","git status","npm test > result.txt"]) {
      assert.notEqual(check(command).verdict,"auto",command);
    }
    assert.notEqual(check("npm test",{workdir:"/tmp"}).verdict,"auto");
    assert.notEqual(check("npm test",{cwd:"/tmp"}).verdict,"auto");
    assert.notEqual(check("npm test",{env:{NODE_OPTIONS:"--require=/tmp/x"}}).verdict,"auto");
    assert.notEqual(check("npm test",{},["*"]).verdict,"auto");
    assert.notEqual(check("npm test",{},["npm test"],{...authority,automaticTesterVerification:false}).verdict,"auto");
    assert.notEqual(check("npm test",{},["npm test"],{...authority,agentId:"implementer"}).verdict,"auto");
    assert.notEqual(assessOpenCodePermission({action:"shell",resources:["npm test"]},root,"approval-required",authority,null).verdict,"auto");
    assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:{command:"npm test",workdir:root},projectPath:root,permissionProfile:"approval-required",automaticTesterVerification:true}).verdict,"auto");
    assert.notEqual(assessAuditorTool({engine:"claude",toolName:"Bash",input:{command:"npm test"},projectPath:root,permissionProfile:"approval-required",automaticTesterVerification:true}).verdict,"auto");
    writeFileSync(join(root,".npmrc"),"script-shell=/bin/sh");
    assert.notEqual(check("npm test").verdict,"auto");
    rmSync(join(root,".npmrc"));
    writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{test:"node --test",pretest:"echo unexpected"}}));
    assert.notEqual(check("npm test").verdict,"auto");
    writeFileSync(join(root,"package.json"),JSON.stringify({scripts:{test:"node custom.js"}}));
    assert.notEqual(check("npm test").verdict,"auto");
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("automatic tester authority requires an explicit positive request, not a question or negation", () => {
  assert.equal(hasExplicitTesterExecutionRequest("Ejecuta las pruebas existentes. No modifiques el código."),true);
  assert.equal(hasExplicitTesterExecutionRequest("Analiza el proyecto. Ejecuta las pruebas existentes cuando el perfil lo permita."),true);
  for (const text of ["¿Cómo ejecutar las pruebas?", "No ejecutes las pruebas.", "No quiero que ejecutes pruebas.", "Ejecuta las pruebas. No debes ejecutar pruebas.", "Ejemplo: ejecuta las pruebas.", "Explica cómo ejecutar pruebas.", "Simula ejecutar las pruebas."]) {
    assert.equal(hasExplicitTesterExecutionRequest(text),false,text);
  }
});

test("automatic Tester Git inspection admits only concrete native metadata requests at the canonical repository", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tester-git-inspection-")));
  try {
    execFileSync("git",["init","-q",root]); mkdirSync(join(root,"src")); mkdirSync(join(root,"test"));
    writeFileSync(join(root,"src/documents.js"),"export {}");
    writeFileSync(join(root,"test/documents.test.js"),"export {}");
    symlinkSync("/etc/passwd",join(root,"src/escape.js"));
    const authority = {instructions:"Ejecuta las pruebas existentes.",agentId:"tester",requireNativeShellEvidence:true,automaticTesterVerification:true};
    const check=(command:string,overrides:Record<string,unknown>={},resources=[command],auth=authority)=>
      assessOpenCodePermission({action:"shell",resources,save:["git diff *"],metadata:{input:{command}}},root,"approval-required",auth,{command,workdir:root,...overrides});
    const exact="git diff --stat -- src/documents.js test/documents.test.js";
    for(const command of ["git status --porcelain","git status --short","git diff --stat",exact,"git diff --check -- src/documents.js","git diff --name-only","git diff -U2 -- src/documents.js","git diff -- src/documents.js","git diff --unified=2 -- test/documents.test.js"]) {
      assert.equal(check(command).verdict,"auto",command);
      assert.equal(assessAuditorTool({engine:"claude",toolName:"Bash",input:{command,workdir:root},projectPath:root,permissionProfile:"approval-required",automaticTesterVerification:true}).verdict,"auto",command);
    }
    for(const command of ["git diff --stat -- ../file","git diff --stat -- src/escape.js","git diff --stat -- .git/config","git diff --stat -- .env","git diff --stat -- /etc/passwd","git diff --stat -- src/missing.js","git diff --stat -- src/*","git diff --ext-diff","git diff --stat --output=/tmp/out","git diff --stat --no-index /etc/passwd src/documents.js","git status; git push","git diff --stat | bash","git diff --stat > output","git diff --stat HEAD~1","git diff","git diff --","git diff -- src/escape.js","git diff -- .env","git diff -U2","git diff -U999999 -- src/documents.js","git diff -U2 -- src/escape.js","git push","git config --local --list"]) {
      assert.notEqual(check(command).verdict,"auto",command);
    }
    for(const overrides of [{workdir:"/tmp"},{cwd:"/tmp"},{env:{GIT_DIR:"/tmp"}},{dangerouslyDisableSandbox:true}]) assert.notEqual(check(exact,overrides).verdict,"auto");
    assert.notEqual(check(exact,{},["git diff *"]).verdict,"auto");
    assert.notEqual(check(exact,{},[exact],{...authority,automaticTesterVerification:false}).verdict,"auto");
    assert.notEqual(check(exact,{},[exact],{...authority,agentId:"reviewer"}).verdict,"auto");
    assert.notEqual(assessOpenCodePermission({action:"shell",resources:[exact]},root,"approval-required",authority,null).verdict,"auto");
    assert.notEqual(assessOpenCodePermission({action:"shell",resources:[exact],metadata:{input:{command:"git status"}}},root,"approval-required",authority,{command:exact,workdir:root}).verdict,"auto");
    execFileSync("git",["-C",root,"config","diff.external","never-run-this-helper"]);
    assert.notEqual(check("git diff -U2 -- src/documents.js").verdict,"auto");
    execFileSync("git",["-C",root,"config","--unset","diff.external"]);
    execFileSync("git",["-C",root,"config","core.fsmonitor","never-run-this-helper"]);
    assert.notEqual(check("git status --porcelain").verdict,"auto");
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("Read-only tool identity diagnostics are auto-approved as exact single segments", () => {
  for (const command of ["node --version", "npm --version", "python3 --version", "jq --version"]) {
    const request = { action: "shell", resources: [command], save: ["*"] };
    const native = { command, workdir: projectPath };
    assert.equal(assessOpenCodePermission(request, projectPath, "workspace-write", undefined, native).verdict, "auto", command);
    assert.equal(claude("Bash", { command }).verdict, "auto", command);
  }
});

test("Version diagnostics admit no short flags, extra arguments, interpreters or file inputs", () => {
  for (const command of ["node -v", "node --version --json", 'node -e "process.exit(0)"', "python --version", "jq --version archivo.json"]) {
    const request = { action: "shell", resources: [command], save: ["*"] };
    const native = { command, workdir: projectPath };
    assert.notEqual(assessOpenCodePermission(request, projectPath, "workspace-write", undefined, native).verdict, "auto", command);
    assert.notEqual(claude("Bash", { command }).verdict, "auto", command);
  }
});

test("Version flag variants never reach automatic approval", () => {
  for (const command of ["node --version=x", "python3 --version --help", "npm --version --json"]) {
    const request = { action: "shell", resources: [command], save: ["*"] };
    const native = { command, workdir: projectPath };
    const nativeVerdict = assessOpenCodePermission(request, projectPath, "workspace-write", undefined, native).verdict;
    const claudeVerdict = claude("Bash", { command }).verdict;
    assert.ok(nativeVerdict === "human" || nativeVerdict === "block", `${command}: ${nativeVerdict}`);
    assert.ok(claudeVerdict === "human" || claudeVerdict === "block", `${command}: ${claudeVerdict}`);
  }
});

test("A safe prefix with a non-authorized, non-destructive segment stays human instead of blocked", () => {
  const chain = "node --version && node --test";
  const verdict = assessOpenCodePermission({ action: "shell", resources: ["node --version", "node --test"], save: ["*"] }, projectPath, "workspace-write", undefined, { command: chain, workdir: projectPath });
  assert.equal(verdict.verdict, "human");
  assert.notEqual(verdict.verdict, "block");
});

test("The 2026-11-28 incident chain stays human and explains how to split commands", () => {
  const chain = 'node --version && node --test && echo "EXIT_CODE=$?"';
  const resources = ["node --version", "node --test", 'echo "EXIT_CODE=$?"'];
  const verdict = assessOpenCodePermission({ action: "shell", resources, save: ["*"] }, projectPath, "workspace-write", undefined, { command: chain, workdir: projectPath });
  assert.equal(verdict.verdict, "human");
  assert.match(verdict.reason, /comandos independientes/);
  assert.doesNotMatch(verdict.reason, /Tester/);
  assert.match(verdict.reason, /batería completa de pruebas/);
  assert.match(verdict.reason, /comando independiente y verificable/);
});

test("A version diagnostic chained to a destructive command remains blocked", () => {
  const command = "node --version; rm -rf /";
  assert.equal(assessOpenCodePermission({ action: "shell", resources: [command], save: ["*"] }, projectPath, "workspace-write", undefined, { command, workdir: projectPath }).verdict, "block", command);
  assert.equal(claude("Bash", { command }).verdict, "block", command);
});

test("explicit native test commands authorize the existing scoped automatic Tester, never a negation or example",()=>{
  for(const input of ["Ejecuta node --test y entrega la salida.","Ejecuta `node --test`.","Corre npm test."]) assert.equal(hasExplicitTesterExecutionRequest(input),true,input);
  for(const input of ["No ejecutes node --test.","Ejecuta npm test. No ejecutes node --test.","Ejemplo: ejecuta node --test.","¿Ejecuta npm test?"]) assert.equal(hasExplicitTesterExecutionRequest(input),false,input);
});

test("explicit full test authority does not follow from a command with extra arguments",()=>{
  for(const input of ["Ejecuta node --test test/unit.test.js.","Ejecuta npm test -- --watch.","Ejecuta node --test && npm install.","Ejecuta `npm test` con argumentos adicionales."]) assert.equal(hasExplicitTesterExecutionRequest(input),false,input);
});

test("a closed Implementer-only restriction does not revoke separately explicit Tester execution",()=>{
 assert.equal(hasExplicitTesterExecutionRequest("Ejecuta las pruebas existentes. El Implementador solo modifica src/text.js y no ejecuta pruebas; el Tester ejecuta directamente npm test una sola vez."),true);
 assert.equal(hasExplicitTesterExecutionRequest("El Implementador no ejecuta pruebas."),false);
 assert.equal(hasExplicitTesterExecutionRequest("Ejecuta las pruebas existentes. El Implementador no ejecuta pruebas. El Tester no ejecuta pruebas."),false);
 assert.equal(hasExplicitTesterExecutionRequest("Ejecuta las pruebas existentes. El Implementador y el Tester no ejecutan pruebas."),false);
 assert.equal(hasExplicitTesterExecutionRequest("Ejecuta las pruebas existentes. El Implementador no ejecuta pruebas. No ejecutes npm test."),false);
});

test("a narrowly scoped implementer-only test prohibition does not cancel Tester authority", () => {
  const text = "Ejecuta las pruebas existentes. El Implementador modifica únicamente src/value.js y no ejecuta pruebas. Tester: ejecuta directamente npm test una vez.";
  assert.equal(hasExplicitTesterExecutionRequest(text), true);
  assert.equal(hasExplicitTesterExecutionRequest(text + " El Tester no ejecuta pruebas."), false);
  assert.equal(hasExplicitTesterExecutionRequest("Ejecuta las pruebas existentes. El Implementador y el Tester no ejecutan pruebas."), false);
  assert.equal(hasExplicitTesterExecutionRequest("El Implementador modifica únicamente src/value.js y no ejecuta pruebas."), false);
});
