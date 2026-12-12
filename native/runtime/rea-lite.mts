import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync, realpathSync, statSync} from "node:fs";
import {isAbsolute, join, relative, resolve, sep} from "node:path";
import {isSensitiveFilesystemPath} from "../../control-center/src/api/filesystem-guards.js";

// REA-lite (Misión IV §1.1): adaptador MCP ligero PROPIO sobre la CLI oficial
// de REA. Solo operaciones estáticas y descubrimiento de capacidades — jamás
// los 170 esquemas completos (~489k tokens medidos) ni ejecución dinámica.
// Argumentos tipados; rutas canónicas confinadas al proyecto autorizado
// (cwd del proceso servidor o FACTORY_REA_PROJECT_ROOT); sin shell;
// timeouts, límites de salida y cancelación; evidencia con digest.

const MAX_OUT = 1_000_000;
const TIMEOUT_DEFAULT = 120_000;
function timeoutMs(): number {
  const n = Number(process.env.FACTORY_REA_TIMEOUT_MS ?? TIMEOUT_DEFAULT);
  return Number.isSafeInteger(n) ? Math.min(600_000, Math.max(1_000, n)) : TIMEOUT_DEFAULT;
}
function projectRoot(): string {
  const raw = process.env.FACTORY_REA_PROJECT_ROOT || process.cwd();
  return realpathSync(resolve(raw));
}
let ROOT = "";
try { ROOT = projectRoot(); } catch { ROOT = ""; }

function fail(msg: string): Error { return new Error(msg); }

const SENSITIVE_RE = /(^|\/)(\.env[^/]*|\.git($|\/)|.*secret.*|.*credential.*|.*token.*|.*private.*|id_rsa[^/]*|\.pem$|\.key$|\.p12$|providers\.env$)/i;
function validateInputPath(input: unknown): string {
  if (typeof input !== "string" || !input.trim() || input.length > 1024) throw fail("input_path debe ser una cadena no vacía (máx. 1024).");
  if (!ROOT) throw fail("Raíz de proyecto REA no resoluble (fail-closed).");
  const joined = isAbsolute(input) ? resolve(input) : resolve(ROOT, input);
  let real: string;
  try { real = realpathSync(joined); } catch { throw fail("input_path no existe: " + input); }
  const rel = relative(ROOT, real);
  if (rel.startsWith(".." + sep) || rel === ".." || isAbsolute(rel)) throw fail("input_path fuera de la raíz de proyecto autorizada: " + input);
  if (isSensitiveFilesystemPath(real) || SENSITIVE_RE.test(real) || SENSITIVE_RE.test(input)) throw fail("input_path sensible rechazada: " + input);
  try { statSync(real); } catch { throw fail("input_path no accesible: " + input); }
  return real;
}
function reaExecutable(): string {
  const env = process.env.FACTORY_REA_EXECUTABLE;
  if (env) {
    if (!isAbsolute(env) || !existsSync(env)) throw fail("FACTORY_REA_EXECUTABLE debe ser una ruta absoluta existente (fail-closed).");
    return env;
  }
  return "rea";
}
interface RunResult { code: number | null; stdout: string; stderr: string; truncated: boolean; durationMs: number; timedOut: boolean; }
function runRea(args: string[], timeout: number, signal: AbortSignal): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const t0 = Date.now();
    const env: Record<string, string> = {};
    for (const k of ["PATH", "HOME", "GHIDRA_INSTALL_DIR", "JAVA_HOME", "REA_APKTOOL_COMMAND", "REA_JADX_MCP_JAR"]) {
      const v = process.env[k]; if (typeof v === "string" && v) env[k] = v;
    }
    let child: ReturnType<typeof spawn>;
    try { child = spawn(reaExecutable(), args, {env, shell: false, stdio: ["ignore", "pipe", "pipe"]}); }
    catch (e) { resolvePromise({code: null, stdout: "", stderr: String(e), truncated: false, durationMs: Date.now() - t0, timedOut: false}); return; }
    const chunks: Buffer[] = []; let total = 0; let truncated = false; let timedOut = false; let killed = false;
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
    const onAbort = () => { kill(); };
    const kill = () => { if (!killed) { killed = true; try { child.kill("SIGTERM"); } catch {} } };
    signal.addEventListener("abort", onAbort, {once: true});
    child.stdout.on("data", (c: Buffer) => {
      total += c.length;
      if (total > MAX_OUT) { truncated = true; kill(); return; }
      chunks.push(c);
    });
    const errChunks: Buffer[] = []; let errTotal = 0;
    child.stderr.on("data", (c: Buffer) => { errTotal += c.length; if (errTotal <= 65536) errChunks.push(c); });
    child.on("error", (e) => {
      clearTimeout(timer); signal.removeEventListener("abort", onAbort);
      resolvePromise({code: null, stdout: Buffer.concat(chunks).toString("utf8"), stderr: String(e), truncated, durationMs: Date.now() - t0, timedOut});
    });
    child.on("close", (code) => {
      clearTimeout(timer); signal.removeEventListener("abort", onAbort);
      resolvePromise({code, stdout: Buffer.concat(chunks).toString("utf8"), stderr: Buffer.concat(errChunks).toString("utf8"), truncated, durationMs: Date.now() - t0, timedOut});
    });
  });
}
function digestOf(s: string): string { return createHash("sha256").update(s).digest("hex"); }
function evidence(tool: string, args: string[], r: RunResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  let parsed: unknown = null; let parseError: string | null = null;
  try { parsed = JSON.parse(r.stdout); } catch { parseError = "salida no-JSON"; }
  return {
    evidenceId: "sha256:" + digestOf(tool + "\n" + args.join("\n") + "\n" + r.stdout),
    tool, command: "rea", args: args.map((a) => a === ROOT || a.startsWith(ROOT + sep) ? relative(ROOT, a) || "." : a),
    exitCode: r.code, durationMs: r.durationMs, timedOut: r.timedOut, truncated: r.truncated,
    cancelled: r.code === null && !r.timedOut,
    stderr: r.stderr.slice(0, 2000) || null,
    output: parsed ?? r.stdout.slice(0, 200_000),
    ...(parseError ? {parseError} : {}),
    ...extra,
  };
}
const TOOLS = [
  {name: "rea_capabilities", description: "Descubre operaciones REA instaladas (disponibilidad y efectos) con filtro opcional. Estático, sin ejecutar artefactos.", inputSchema: {type: "object", properties: {query: {type: "string", maxLength: 200}, limit: {type: "integer", minimum: 1, maximum: 100}}, additionalProperties: false}},
  {name: "rea_analyze_javascript", description: "Análisis ESTÁTICO de una aplicación JavaScript/Electron (directorio o ASAR) dentro del proyecto. No ejecuta el artefacto.", inputSchema: {type: "object", properties: {input_path: {type: "string", maxLength: 1024}}, required: ["input_path"], additionalProperties: false}},
  {name: "rea_inspect_artifact", description: "Inspección estática de un artefacto/paquete del proyecto (observaciones y siguientes sondas). No ejecuta el artefacto.", inputSchema: {type: "object", properties: {input_path: {type: "string", maxLength: 1024}}, required: ["input_path"], additionalProperties: false}},
  {name: "rea_analyze_overview", description: "Resumen estático de una app/programa del proyecto. No ejecuta el artefacto.", inputSchema: {type: "object", properties: {input_path: {type: "string", maxLength: 1024}}, required: ["input_path"], additionalProperties: false}},
  {name: "rea_inspect_binary_layout", description: "Layout estático de un binario ELF/objeto del proyecto, sin ejecutar el objeto. Requiere proveedor REA local; si no está disponible devuelve su diagnóstico.", inputSchema: {type: "object", properties: {input_path: {type: "string", maxLength: 1024}}, required: ["input_path"], additionalProperties: false}},
];
const STATIC_CMD: Record<string, string> = {
  rea_analyze_javascript: "analyze-javascript-application",
  rea_inspect_artifact: "inspect-artifact",
  rea_analyze_overview: "analyze",
  rea_inspect_binary_layout: "inspect-binary-layout",
};
async function callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  if (name === "rea_capabilities") {
    const query = typeof args.query === "string" ? args.query : "";
    if (query.length > 200) throw fail("query demasiado larga (máx. 200).");
    const limit = Number.isSafeInteger(args.limit) ? Math.min(100, Math.max(1, Number(args.limit))) : 30;
    const r = await runRea(["capabilities", "--format", "json"], Math.min(timeoutMs(), 30_000), signal);
    if (r.code !== 0) return evidence(name, ["capabilities"], r);
    let parsed: {capabilities?: Array<Record<string, unknown>>} = {};
    try { parsed = JSON.parse(r.stdout) as typeof parsed; } catch { /* evidencia conserva texto */ }
    const all = Array.isArray(parsed.capabilities) ? parsed.capabilities : [];
    const q = query.toLowerCase();
    const filtered = q ? all.filter((c) => String(c.operation ?? "").toLowerCase().includes(q)) : all;
    const page = filtered.slice(0, limit).map((c) => ({operation: c.operation, available: c.available, availability_code: c.availability_code ?? null, effects: c.effects ?? null}));
    return evidence(name, ["capabilities"], {...r, stdout: JSON.stringify({total: filtered.length, returned: page.length, operations: page})}, {query: query || null});
  }
  const cmd = STATIC_CMD[name];
  if (!cmd) throw fail("Herramienta REA-lite desconocida: " + name);
  const real = validateInputPath(args.input_path);
  const argv = [cmd, real, "--format", "json"];
  const r = await runRea(argv, timeoutMs(), signal);
  return evidence(name, argv, r, {inputPath: relative(ROOT, real) || "."});
}

// Servidor MCP stdio mínimo (JSON-RPC 2.0 por líneas), sin dependencias.
const pending = new Map<number, AbortController>();
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk: string) => {
  buf += chunk;
  let i: number;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg: {id?: number; method?: string; params?: Record<string, unknown>};
    try { msg = JSON.parse(line); } catch { continue; }
    const reply = (obj: unknown) => process.stdout.write(JSON.stringify(obj) + "\n");
    try {
      if (msg.method === "initialize") {
        reply({jsonrpc: "2.0", id: msg.id, result: {protocolVersion: "2025-03-26", capabilities: {tools: {}}, serverInfo: {name: "rea-lite", version: "1.0.0"}}});
      } else if (msg.method === "tools/list") {
        reply({jsonrpc: "2.0", id: msg.id, result: {tools: TOOLS}});
      } else if (msg.method === "tools/call" && typeof msg.id === "number") {
        const params = (msg.params ?? {}) as {name?: string; arguments?: Record<string, unknown>};
        const ac = new AbortController(); pending.set(msg.id, ac);
        try {
          const out = await callTool(String(params.name ?? ""), params.arguments ?? {}, ac.signal);
          reply({jsonrpc: "2.0", id: msg.id, result: {content: [{type: "text", text: JSON.stringify(out, null, 1)}]}});
        } catch (e) {
          reply({jsonrpc: "2.0", id: msg.id, result: {content: [{type: "text", text: String(e instanceof Error ? e.message : e)}], isError: true}});
        } finally { pending.delete(msg.id); }
      } else if (msg.method === "notifications/cancelled") {
        const rid = Number((msg.params ?? {}).requestId);
        pending.get(rid)?.abort();
      } else if (msg.id !== undefined && msg.method) {
        reply({jsonrpc: "2.0", id: msg.id, error: {code: -32601, message: "Método no soportado: " + msg.method}});
      }
    } catch (e) {
      if (msg.id !== undefined) reply({jsonrpc: "2.0", id: msg.id, error: {code: -32603, message: String(e)}});
    }
  }
});
