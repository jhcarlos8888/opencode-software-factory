import { delimiter, dirname, join, resolve } from "node:path";
import { lstatSync, realpathSync, accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { mkdir, lstat, realpath, chmod, readFile, writeFile, rename, unlink } from "node:fs/promises";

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
  // Cierre contingencias §2 + aceptación §1: aprovisionar en el perfil
  // aislado SOLO las entradas de autenticación del ejecutor (formato oficial
  // de OpenCode: auth.json) de los proveedores en la lista permitida por el
  // operador (FACTORY_OPENCODE_AUTH_PROVIDERS; defecto: rutas ejecutoras
  // verificadas opencode-go/opencode + openrouter), copiadas desde el almacén
  // del anfitrión. Reglas duras (corrección aceptación):
  //  · El archivo del perfil queda EXACTAMENTE con el conjunto permitido
  //    presente en el anfitrión: entradas retiradas (del anfitrión o de la
  //    lista) NO se conservan (sin mezcla con el archivo previo).
  //  · Validación fail-closed del destino: si existe y es enlace simbólico,
  //    no es archivo regular, tiene otro propietario o más de un enlace
  //    duro ⇒ se ABORTA (jamás se sigue un enlace ni se sobrescribe lo ajeno).
  //  · Escritura segura: temporal 0600 en el mismo directorio validado +
  //    rename atómico; el directorio del perfil ya fue validado (700/propio).
  //  · El almacén anfitrión se lee solo si es archivo regular no-enlace del
  //    propio usuario; los valores jamás se registran ni se devuelven.
  {
    const allow = new Set((process.env.FACTORY_OPENCODE_AUTH_PROVIDERS ?? "opencode-go,opencode,openrouter")
      .split(",").map((s) => s.trim()).filter(Boolean));
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    const unsafe = (info: Awaited<ReturnType<typeof lstat>>): boolean =>
      info.isSymbolicLink() || !info.isFile() || info.nlink !== 1 || (uid !== null && info.uid !== uid);
    let picked: Record<string, unknown> = {};
    if (allow.size) {
      const hostData = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME !== env.XDG_DATA_HOME
        ? process.env.XDG_DATA_HOME : join(homedir(), ".local", "share");
      const hostAuthPath = join(hostData, "opencode", "auth.json");
      try {
        const hinfo = await lstat(hostAuthPath);
        if (!hinfo.isSymbolicLink() && hinfo.isFile() && (uid === null || hinfo.uid === uid)) {
          const hostAuth: unknown = JSON.parse(await readFile(hostAuthPath, "utf8"));
          if (hostAuth && typeof hostAuth === "object" && !Array.isArray(hostAuth)) {
            for (const [provider, entry] of Object.entries(hostAuth as Record<string, unknown>)) {
              if (allow.has(provider) && entry && typeof entry === "object") picked[provider] = entry;
            }
          }
        }
      } catch { picked = {}; /* sin almacén anfitrión legible/seguro: conjunto vacío honesto */ }
    }
    const profileAuthPath = join(root, "data", "opencode", "auth.json");
    const pinfo = await lstat(profileAuthPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (pinfo && unsafe(pinfo)) {
      throw new Error("auth.json del perfil OpenCode no seguro (enlace/propietario/tipo): " + profileAuthPath);
    }
    if (Object.keys(picked).length) {
      const tmpPath = profileAuthPath + ".tmp-" + process.pid;
      await writeFile(tmpPath, JSON.stringify(picked), { mode: 0o600, flag: "wx" });
      await rename(tmpPath, profileAuthPath);
      await chmod(profileAuthPath, 0o600);
    } else if (pinfo) {
      await unlink(profileAuthPath); // nada permitido presente: no conservar credenciales retiradas
    }
  }
  return env;
}


export function factoryOpenCodeDatabasePath(stateRoot = process.env.FACTORY_STATE_DIR ?? join(homedir(), ".local", "state", "opencode-software-factory")): string {
  return resolve(stateRoot, "control-center", "opencode-profile", "data", "opencode", "opencode.db");
}
