import {spawn} from "node:child_process";
import {existsSync, readFileSync, readdirSync, statSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";

// Lanzador Playwright MCP portable (Misión IV §1.3): detecta un Chromium
// compatible ya instalado — jamás descarga ni instala nada.
// Orden: FACTORY_PLAYWRIGHT_EXECUTABLE > caché de Playwright
// (chromium-*/chrome-linux64/chrome, luego headless_shell) > rutas del sistema.
// FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN=1 imprime {executable} y sale (doctor/tests).

const PINNED = "@playwright/mcp@0.0.78";
const PINNED_VERSION = "0.0.78";

// Misión V §1.4: resolución OFFLINE del paquete fijado. Jamás `npx -y`
// (podría descargar): se usa una instalación local ya presente con la
// versión exacta — caché npx, instalación global o FACTORY_PLAYWRIGHT_MCP_DIR.
function packageEntry(pkgDir: string): string | null {
  try {
    const meta = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {version?: unknown; bin?: unknown};
    if (meta.version !== PINNED_VERSION) return null;
    const bin = typeof meta.bin === "string" ? meta.bin : (meta.bin as Record<string, unknown> | undefined)?.["playwright-mcp"];
    const rel = typeof bin === "string" ? bin : "cli.js";
    const entry = join(pkgDir, rel);
    return isFile(entry) ? entry : null;
  } catch { return null; }
}
export function resolveMcpPackage(): {entry: string} | {error: string} {
  const explicit = process.env.FACTORY_PLAYWRIGHT_MCP_DIR;
  if (explicit) {
    const found = packageEntry(explicit) ?? packageEntry(join(explicit, "@playwright", "mcp"));
    if (found) return {entry: found};
    return {error: `FACTORY_PLAYWRIGHT_MCP_DIR no contiene ${PINNED} (versión exacta): ${explicit}. Corrige la variable o elimínala.`};
  }
  const npmCache = process.env.npm_config_cache || join(homedir(), ".npm");
  let hashDirs: string[] = [];
  try { hashDirs = readdirSync(join(npmCache, "_npx")).sort(); } catch {}
  for (const h of hashDirs) {
    const found = packageEntry(join(npmCache, "_npx", h, "node_modules", "@playwright", "mcp"));
    if (found) return {entry: found};
  }
  const globalRoots = ["/usr/lib/node_modules", "/usr/local/lib/node_modules",
    join(homedir(), ".npm-global", "lib", "node_modules"), join(homedir(), ".local", "lib", "node_modules"),
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(":").filter(Boolean) : [])];
  for (const root of globalRoots) {
    const found = packageEntry(join(root, "@playwright", "mcp"));
    if (found) return {entry: found};
  }
  return {error: `Playwright MCP ${PINNED} no encontrado localmente (caché npx ${join(npmCache, "_npx")} ni instalación global). Instálalo manualmente una vez (p. ej. \`npm install -g ${PINNED}\`) o fija FACTORY_PLAYWRIGHT_MCP_DIR a una instalación existente de esa versión exacta. Este lanzador jamás descarga paquetes.`};
}
export function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}
function newestIn(cache: string): string | null {
  let entries: string[] = [];
  try { entries = readdirSync(cache).sort().reverse(); } catch { return null; }
  const rels = ["chrome-linux64/chrome", "chrome-linux64/headless_shell", "chrome-linux/chrome"];
  for (const dir of entries) {
    if (!/^chromium/.test(dir)) continue;
    for (const rel of rels) { const c = join(cache, dir, rel); if (isFile(c)) return c; }
  }
  return null;
}
export function resolveChromium(): {executable: string} | {error: string} {
  const explicit = process.env.FACTORY_PLAYWRIGHT_EXECUTABLE;
  if (explicit) {
    return isFile(explicit)
      ? {executable: explicit}
      : {error: `FACTORY_PLAYWRIGHT_EXECUTABLE apunta a un archivo inexistente: ${explicit}. Corrige la variable o elimínala (fail-closed, sin descarga automática).`};
  }
  const cache = process.env.FACTORY_PLAYWRIGHT_CACHE || join(homedir(), ".cache", "ms-playwright");
  const found = newestIn(cache);
  if (found) return {executable: found};
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"]) {
    if (isFile(p)) return {executable: p};
  }
  return {error: `Playwright MCP: no se encontró ningún Chromium compatible en ${cache} ni en rutas del sistema. Instálalo manualmente (p. ej. \`npx playwright install chromium\`) o fija FACTORY_PLAYWRIGHT_EXECUTABLE. Este lanzador jamás descarga componentes.`};
}

const resolved = resolveChromium();
if ("error" in resolved) {
  process.stderr.write(resolved.error + "\n");
  process.exit(2);
}
const pkg = resolveMcpPackage();
if ("error" in pkg) {
  process.stderr.write(pkg.error + "\n");
  process.exit(2);
}
if (process.env.FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN === "1") {
  process.stdout.write(JSON.stringify({executable: resolved.executable, pinned: PINNED, mcpEntry: pkg.entry}) + "\n");
  process.exit(0);
}
const args = [pkg.entry, "--headless", "--isolated", "--executable-path", resolved.executable, ...process.argv.slice(2)];
const child = spawn(process.execPath, args, {stdio: "inherit", env: process.env});
const forward = (sig: NodeJS.Signals) => { try { child.kill(sig); } catch {} };
process.on("SIGINT", forward);
process.on("SIGTERM", forward);
child.on("error", (e) => { process.stderr.write(`playwright-launch: no se pudo iniciar el servidor MCP: ${e}\n`); process.exit(2); });
child.on("close", (code) => process.exit(code ?? 2));
