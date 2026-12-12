import {spawn} from "node:child_process";
import {existsSync, readdirSync, statSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";

// Lanzador Playwright MCP portable (Misión IV §1.3): detecta un Chromium
// compatible ya instalado — jamás descarga ni instala nada.
// Orden: FACTORY_PLAYWRIGHT_EXECUTABLE > caché de Playwright
// (chromium-*/chrome-linux64/chrome, luego headless_shell) > rutas del sistema.
// FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN=1 imprime {executable} y sale (doctor/tests).

const PINNED = "@playwright/mcp@0.0.78";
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
if (process.env.FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN === "1") {
  process.stdout.write(JSON.stringify({executable: resolved.executable, pinned: PINNED}) + "\n");
  process.exit(0);
}
const args = ["-y", PINNED, "--headless", "--isolated", "--executable-path", resolved.executable, ...process.argv.slice(2)];
const child = spawn("npx", args, {stdio: "inherit", env: process.env});
const forward = (sig: NodeJS.Signals) => { try { child.kill(sig); } catch {} };
process.on("SIGINT", forward);
process.on("SIGTERM", forward);
child.on("error", (e) => { process.stderr.write(`playwright-launch: no se pudo iniciar npx: ${e}\n`); process.exit(2); });
child.on("close", (code) => process.exit(code ?? 2));
