import { delimiter, dirname, join, resolve } from "node:path";
import { lstatSync, realpathSync, accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { mkdir, lstat, realpath, chmod, readFile, writeFile } from "node:fs/promises";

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
export async function prepareFactoryOpenCodeEnvironment(stateRoot: string): Promise<Record<string, string>> {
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
  // Cierre contingencias §2: aprovisionar en el perfil aislado SOLO las
  // entradas de autenticación del ejecutor (formato oficial de OpenCode:
  // auth.json) de los proveedores en la lista permitida por el operador
  // (FACTORY_OPENCODE_AUTH_PROVIDERS; defecto: rutas ejecutoras verificadas
  // opencode-go/opencode + openrouter). Se copian desde el almacén de
  // autenticación del anfitrión del mismo usuario; los valores jamás se
  // registran, devuelven ni exponen en eventos. Sin almacén anfitrión, el
  // aprovisionamiento es un no-op honesto (el ejecutor fallará por candidato
  // y la contingencia FAMR avanzará). Archivo de perfil 0600.
  {
    const allow = new Set((process.env.FACTORY_OPENCODE_AUTH_PROVIDERS ?? "opencode-go,opencode,openrouter")
      .split(",").map((s) => s.trim()).filter(Boolean));
    if (allow.size) {
      const hostData = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME !== env.XDG_DATA_HOME
        ? process.env.XDG_DATA_HOME : join(homedir(), ".local", "share");
      const hostAuthPath = join(hostData, "opencode", "auth.json");
      const profileAuthPath = join(root, "data", "opencode", "auth.json");
      try {
        const hostAuth: unknown = JSON.parse(await readFile(hostAuthPath, "utf8"));
        if (hostAuth && typeof hostAuth === "object" && !Array.isArray(hostAuth)) {
          const picked: Record<string, unknown> = {};
          for (const [provider, entry] of Object.entries(hostAuth as Record<string, unknown>)) {
            if (allow.has(provider) && entry && typeof entry === "object") picked[provider] = entry;
          }
          if (Object.keys(picked).length) {
            let existing: Record<string, unknown> = {};
            try {
              const parsed: unknown = JSON.parse(await readFile(profileAuthPath, "utf8"));
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) existing = parsed as Record<string, unknown>;
            } catch { existing = {}; }
            await writeFile(profileAuthPath, JSON.stringify({ ...existing, ...picked }), { mode: 0o600 });
            await chmod(profileAuthPath, 0o600);
          }
        }
      } catch { /* sin almacén anfitrión legible: no-op (sin valores en registros) */ }
    }
  }
  return env;
}


export function factoryOpenCodeDatabasePath(stateRoot = process.env.FACTORY_STATE_DIR ?? join(homedir(), ".local", "state", "opencode-software-factory")): string {
  return resolve(stateRoot, "control-center", "opencode-profile", "data", "opencode", "opencode.db");
}
