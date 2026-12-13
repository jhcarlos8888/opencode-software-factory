import { delimiter, dirname, join, resolve } from "node:path";
import { lstatSync, realpathSync, accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { mkdir, lstat, realpath, chmod, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";

/** Keep Node, OpenCode and the user's toolchain available to shell subprocesses. */
export function buildOpenCodeChildPath(
  runtimeBin: string,
  opencodeExecutable: string,
  inheritedPath: string | undefined,
  separator = delimiter
): string {
  const candidates = [runtimeBin, dirname(opencodeExecutable), ...(inheritedPath ?? "").split(separator)];
  return [...new Set(candidates.filter(Boolean))].join(separator);
}

/** Append the installed Bun toolchain without overriding existing commands. */
export function appendInstalledBunPath(path: string | undefined, home = homedir(), separator = delimiter): string {
  const entries = (path ?? "").split(separator).filter(Boolean);
  const bin = join(home, ".bun", "bin");
  const exe = join(bin, "bun");
  try {
    if (realpathSync(bin) !== bin || realpathSync(exe) !== exe || !lstatSync(exe).isFile()) return entries.join(separator);
    accessSync(exe, constants.X_OK);
    if (!entries.includes(bin)) entries.push(bin);
  } catch { /* Bun is optional. */ }
  return entries.join(separator);
}

/** Use a factory-owned OpenCode database and service state, never the CLI DB.
 * Keep existing config discovery; provider authentication is explicitly
 * provisioned into this profile via the native auth import command. */
export async function prepareFactoryOpenCodeEnvironment(stateRoot: string, opts?: { opencodeExecutable?: string }): Promise<Record<string, string>> {
  const root = resolve(stateRoot, "control-center", "opencode-profile");
  await mkdir(root, { recursive: true, mode: 0o700 });
  async function privateDirectory(path: string) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path ||
        (typeof process.getuid === "function" && info.uid !== process.getuid())) {
      throw new Error("Perfil aislado de OpenCode no seguro: " + path);
    }
    await chmod(path, 0o700);
  }
  await privateDirectory(root);
  const env: Record<string, string> = {};
  for (const [key, name] of [["XDG_DATA_HOME", "data"], ["XDG_STATE_HOME", "state"], ["XDG_CACHE_HOME", "cache"]]) {
    const path = join(root, name!);
    await mkdir(path, { mode: 0o700, recursive: true });
    await privateDirectory(path);
    const db = join(path, "opencode");
    await mkdir(db, { mode: 0o700, recursive: true });
    await privateDirectory(db);
    env[key!] = path;
  }
  for (const name of ["opencode.db", "opencode.db-wal", "opencode.db-shm"]) {
    const path = join(root, "data", "opencode", name);
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 ||
        (typeof process.getuid === "function" && info.uid !== process.getuid())))
      throw new Error("Base aislada de OpenCode no segura: " + path);
    if (info) await chmod(path, 0o600);
  }
  // Aceptación §1/§2: las credenciales del ejecutor NO viven en auth.json
  // (OpenCode v2 las guarda en su BD); el mecanismo oficial es
  // `opencode auth export/import`. Este prepare solo retira el legado
  // auth.json si existiera (validado: enlace/propietario/tipo ⇒ aborta;
  // jamás se conserva porque el ejecutor ya no lo usa y retendría secretos
  // retirados). El aprovisionamiento real ocurre en
  // provisionOpenCodeAuth cuando el llamador pasa opencodeExecutable.
  {
    const legacyAuthPath = join(root, "data", "opencode", "auth.json");
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    const linfo = await lstat(legacyAuthPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (linfo) {
      if (linfo.isSymbolicLink() || !linfo.isFile() || linfo.nlink !== 1 || (uid !== null && linfo.uid !== uid)) {
        throw new Error("auth.json heredado del perfil OpenCode no seguro (enlace/propietario/tipo): " + legacyAuthPath);
      }
      await unlink(legacyAuthPath);
    }
  }
  if (opts?.opencodeExecutable) {
    await provisionOpenCodeAuth(opts.opencodeExecutable, env).catch(() => []);
  }
  return env;
}


/**
 * Aprovisiona credenciales en el perfil aislado por el mecanismo OFICIAL del
 * ejecutor (`opencode auth export` en el anfitrión → filtrar por la lista
 * permitida FACTORY_OPENCODE_AUTH_PROVIDERS → `opencode auth import` en el
 * perfil), y retira del perfil toda credencial fuera del conjunto vigente
 * (`auth logout`): las retiradas jamás se conservan. Los valores viajan solo
 * en memoria entre ambos procesos hijos; nunca se registran ni devuelven.
 * Sin binario/almacén legible es un no-op honesto (el ejecutor fallará por
 * candidato y la contingencia FAMR avanzará). Devuelve los proveedores
 * importados (nombres, jamás valores).
 */
export async function provisionOpenCodeAuth(executable: string, profileEnv: Record<string, string>): Promise<string[]> {
  const allow = new Set((process.env.FACTORY_OPENCODE_AUTH_PROVIDERS ?? "opencode-go,opencode,openrouter")
    .split(",").map((part) => part.trim()).filter(Boolean));
  if (!allow.size) return [];
  const hostEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
    if (hostEnv[key] && profileEnv[key] && hostEnv[key] === profileEnv[key]) delete hostEnv[key];
  }
  const runAuth = (args: string[], env: NodeJS.ProcessEnv, input?: string): Promise<string> =>
    new Promise((resolveRun, rejectRun) => {
      const child = spawn(executable, args, { env, timeout: 30000 });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => { out += chunk; if (out.length > 8 * 1024 * 1024) child.kill(); });
      child.stderr.on("data", () => { /* jamás se propagan salidas con credenciales */ });
      child.on("error", rejectRun);
      child.on("close", (code: number | null) => {
        if (code === 0) resolveRun(out);
        else rejectRun(new Error("auth " + args[0] + " rc=" + String(code)));
      });
      if (input !== undefined) child.stdin.end(input); else child.stdin.end();
    });
  let exported: unknown;
  try {
    exported = JSON.parse(await runAuth(["auth", "export"], hostEnv));
  } catch { return []; }
  if (!Array.isArray(exported)) return [];
  const isEntry = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const picked = exported.filter((entry) => isEntry(entry) && allow.has(String(entry.integrationID ?? "")));
  const profileFullEnv: NodeJS.ProcessEnv = { ...hostEnv, ...profileEnv };
  // El perfil aislado comparte el puerto del servicio gestionado con el
  // anfitrión: sin puerto propio, `auth import/export` intentan arrancar el
  // servicio en el puerto ocupado y fallan. Se fija un puerto efímero libre
  // SOLO en la configuración del perfil (service set port); best-effort.
  try {
    const freePort = await new Promise<number>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once("error", rejectPort);
      probe.listen(0, "127.0.0.1", () => {
        const address = probe.address();
        probe.close(() => (typeof address === "object" && address ? resolvePort(address.port) : rejectPort(new Error("sin puerto libre"))));
      });
    });
    await runAuth(["service", "set", "port", String(freePort)], profileFullEnv);
  } catch { /* sin puerto propio, los auth del perfil fallarán honestamente */ }
  if (picked.length) {
    try { await runAuth(["auth", "import"], profileFullEnv, JSON.stringify(picked)); } catch { return []; }
  }
  try {
    const profileExported: unknown = JSON.parse(await runAuth(["auth", "export"], profileFullEnv));
    if (Array.isArray(profileExported)) {
      const keepIds = new Set(picked.map((entry) => String(entry.id ?? "")));
      for (const entry of profileExported) {
        if (!isEntry(entry)) continue;
        const integration = String(entry.integrationID ?? "");
        const id = String(entry.id ?? "");
        if (!allow.has(integration) || !keepIds.has(id)) {
          try { await runAuth(["auth", "logout", integration, id], profileFullEnv); } catch { /* retirada best-effort sin valores */ }
        }
      }
    }
  } catch { /* sin lectura del perfil: nada que retirar */ }
  return [...new Set(picked.map((entry) => String(entry.integrationID)))];
}

export function factoryOpenCodeDatabasePath(stateRoot = process.env.FACTORY_STATE_DIR ?? join(homedir(), ".local", "state", "opencode-software-factory")): string {
  return resolve(stateRoot, "control-center", "opencode-profile", "data", "opencode", "opencode.db");
}
