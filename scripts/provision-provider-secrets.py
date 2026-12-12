#!/usr/bin/env python3
"""Aprovisionamiento local de secretos de proveedor (Fase B/§5, endurecido Fase I §I.6).

Canal del OPERADOR, sin shell: este script jamás usa `source` ni evalúa el
contenido; parsea datos con una lista EXPLÍCITA de variables autorizadas.

Lee un archivo de claves FUERA del repo (p. ej. ~/Downloads/Keys.txt) y
escribe ~/.config/software-factory/secrets/providers.env (dir 700, archivo
600, escritura atómica) con referencias env:. Las claves jamás se imprimen
(ni valores ni longitudes): la salida solo lista NOMBRES de variables.

Formatos de origen aceptados (estrictos; cualquier ambigüedad rechaza TODO
el archivo sin escribir nada):
  - Parejas etiqueta/clave: línea de etiqueta mapeada y la línea siguiente
    no vacía con la clave (una sola palabra, charset de clave).
  - Líneas NOMBRE=valor con NOMBRE ∈ ALLOWED_ENV_NAMES (jamás PATH/HOME/etc).

Variables autorizadas (lista cerrada): OPENROUTER_API_KEY, GROQ_API_KEY,
NVIDIA_API_KEY, OPENCODE_GO_API_KEY y FACTORY_PROVIDER_KEY_APMIX. Esta última
es de proveedor NO identificado: se conserva aprovisionada pero DESHABILITADA
— no registrarla como proveedor ni transmitirla jamás.
Etiquetas por defecto: OpenRouter/Groq/NVIDIA/OpenCode Go/APMIX. Una etiqueta
sin mapeo rechaza el archivo (--map PREFIJO=ENV_NAME solo hacia la lista).
Valores: charset ^[A-Za-z0-9][A-Za-z0-9._~+/@:=-]*$ (≤512); metacaracteres de
shell, espacios o comillas rechazan. Duplicados rechazan. Destino dentro del
repo, symlinks en cualquier componente, propietario distinto del euid o
permisos no aplicables ⇒ rechazo. No sobrescribe sin --force.
"""
from __future__ import annotations

import argparse
import os
import pathlib
import re
import sys
import tempfile

DEFAULT_DEST = pathlib.Path.home() / ".config" / "software-factory" / "secrets" / "providers.env"
ALLOWED_ENV_NAMES = frozenset({
    "OPENROUTER_API_KEY",
    "GROQ_API_KEY",
    "NVIDIA_API_KEY",
    "OPENCODE_GO_API_KEY",
    "FACTORY_PROVIDER_KEY_APMIX",  # proveedor no identificado: SOLO conservar, deshabilitada
})
DISABLED_NAMES = frozenset({"FACTORY_PROVIDER_KEY_APMIX"})
DEFAULT_MAP = {
    "openrouter": "OPENROUTER_API_KEY",
    "groq": "GROQ_API_KEY",
    "nvidia": "NVIDIA_API_KEY",
    "nvida": "NVIDIA_API_KEY",
    "opencode": "OPENCODE_GO_API_KEY",
    "apmix": "FACTORY_PROVIDER_KEY_APMIX",
    "open": "OPENROUTER_API_KEY",  # solo si no casa openrouter/opencode (orden por longitud)
}
ENV_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{2,63}$")
KEYVAL_RE = re.compile(r"^([A-Z][A-Z0-9_]{2,63})\s*[:=]\s*(\S+)\s*$")
VALUE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._~+/@:=-]{0,511}$")


def valid_value(value: str) -> bool:
    return bool(VALUE_RE.match(value))


def _add(out: dict[str, str], name: str, value: str) -> None:
    if name not in ALLOWED_ENV_NAMES:
        raise ValueError(f"Variable no autorizada (lista cerrada): {name}")
    if name in out:
        raise ValueError(f"Variable duplicada en el origen: {name}")
    if not valid_value(value):
        raise ValueError(f"Valor con formato rechazado para {name} (charset de clave); nada se escribió.")
    out[name] = value


def parse_source(text: str, extra_map: dict[str, str]) -> dict[str, str]:
    """Devuelve {ENV_NAME: valor} validado. Errores solo nombran variables/etiquetas, jamás valores."""
    out: dict[str, str] = {}
    lines = [ln.strip() for ln in text.splitlines()]
    mapping = {**DEFAULT_MAP, **{k.lower(): v for k, v in extra_map.items()}}
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        if not line:
            continue
        m = KEYVAL_RE.match(line)
        if m:
            name, value = m.group(1), m.group(2)
            if not ENV_NAME_RE.match(name):
                raise ValueError(f"Nombre de variable inválido en el origen: {name}")
            _add(out, name, value)
            continue
        # Línea de etiqueta: la clave es la siguiente línea no vacía de una
        # sola palabra que NO sea a su vez un KEY=valor (ambiguo ⇒ sin clave).
        j = i
        while j < len(lines) and not lines[j]:
            j += 1
        if j >= len(lines):
            break
        candidate = lines[j]
        if any(c.isspace() for c in candidate) or KEYVAL_RE.match(candidate):
            continue
        label_norm = re.sub(r"[^a-z0-9]+", "", line.lower())
        env_name = None
        for prefix, target in sorted(mapping.items(), key=lambda kv: -len(kv[0])):
            if label_norm.startswith(prefix):
                env_name = target
                break
        if env_name is None:
            slug = re.sub(r"[^A-Z0-9]+", "_", line.upper()).strip("_")[:40] or "SIN_ETIQUETA"
            raise ValueError(
                f"Etiqueta sin mapeo autorizado: {slug} "
                "(usa --map PREFIJO=ENV_NAME hacia la lista cerrada de variables).")
        _add(out, env_name, candidate)
        i = j + 1
    return out


def _dest_rejection(dest: pathlib.Path) -> str | None:
    """None si el destino es aceptable; mensaje (sin valores) si no."""
    repo_root = pathlib.Path(__file__).resolve().parent.parent
    dest_abs = dest if dest.is_absolute() else pathlib.Path.cwd() / dest
    resolved = dest_abs.resolve()
    if resolved == repo_root or repo_root in resolved.parents:
        return "el destino está dentro del repositorio público; jamás se escriben secretos en el repo."
    # Ningún componente existente puede ser enlace simbólico.
    cur = dest_abs
    while True:
        if cur.is_symlink():
            return "un componente del destino es enlace simbólico; fail-closed."
        if cur.parent == cur:
            break
        cur = cur.parent
    if dest_abs.exists() and dest_abs.is_symlink():
        return "el destino es un enlace simbólico; fail-closed."
    return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", type=pathlib.Path, default=pathlib.Path.home() / "Downloads" / "Keys.txt")
    ap.add_argument("--dest", type=pathlib.Path, default=DEFAULT_DEST)
    ap.add_argument("--map", action="append", default=[], metavar="PREFIJO=ENV_NAME",
                    help="Mapeo etiqueta->variable (solo hacia ALLOWED_ENV_NAMES).")
    ap.add_argument("--force", action="store_true", help="Sobrescribir el destino si existe.")
    args = ap.parse_args(argv)

    extra_map: dict[str, str] = {}
    for item in args.map:
        if "=" not in item:
            ap.error(f"--map debe tener forma PREFIJO=ENV_NAME: {item!r}")
        prefix, env_name = item.split("=", 1)
        if env_name not in ALLOWED_ENV_NAMES:
            ap.error(f"ENV_NAME fuera de la lista autorizada: {env_name!r} (permitidas: {', '.join(sorted(ALLOWED_ENV_NAMES))})")
        extra_map[prefix.strip().lower()] = env_name

    rejection = _dest_rejection(args.dest)
    if rejection:
        print(f"RECHAZADO: {rejection}", file=sys.stderr)
        return 2
    if args.dest.exists() and not args.force:
        print("RECHAZADO: el destino ya existe; usa --force para sobrescribirlo "
              "(el contenido actual no se muestra).", file=sys.stderr)
        return 2
    if args.source.is_symlink():
        print("RECHAZADO: el origen es un enlace simbólico; fail-closed.", file=sys.stderr)
        return 2
    if args.source.resolve() == args.dest.resolve():
        print("RECHAZADO: origen y destino serían el mismo archivo.", file=sys.stderr)
        return 2
    try:
        text = args.source.read_text(encoding="utf-8", errors="strict")
    except OSError as e:
        print(f"RECHAZADO: no se pudo leer el origen ({e.__class__.__name__}).", file=sys.stderr)
        return 2
    try:
        secrets = parse_source(text, extra_map)
    except ValueError as e:
        print(f"RECHAZADO: {e}", file=sys.stderr)
        return 2
    if not secrets:
        print("RECHAZADO: el origen no contiene ninguna clave reconocible "
              "(pareja etiqueta/clave o KEY=valor).", file=sys.stderr)
        return 2

    dest_dir = args.dest.parent
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(dest_dir, 0o700)
        st = dest_dir.stat()
        if st.st_uid != os.geteuid() or (st.st_mode & 0o777) != 0o700:
            print("RECHAZADO: no se pudo aplicar/verificar propietario y permisos 700 del directorio destino.", file=sys.stderr)
            return 2
    except OSError as e:
        print(f"RECHAZADO: directorio destino no utilizable ({e.__class__.__name__}).", file=sys.stderr)
        return 2

    body = "".join(f"{name}={value}\n" for name, value in sorted(secrets.items()))
    tmp_path: pathlib.Path | None = None
    try:
        # mkstemp: archivo exclusivo nuevo (0600 por el sistema), sin collisiones.
        fd, tmp_name = tempfile.mkstemp(prefix=".providers-", dir=str(dest_dir))
        tmp_path = pathlib.Path(tmp_name)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(body)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, args.dest)
        tmp_path = None
        st = args.dest.stat()
        if st.st_uid != os.geteuid() or (st.st_mode & 0o777) != 0o600:
            print("RECHAZADO: permisos finales del destino no verificables (600).", file=sys.stderr)
            return 2
    except OSError as e:
        print(f"RECHAZADO: escritura atómica fallida ({e.__class__.__name__}); nada se publicó en el destino.", file=sys.stderr)
        return 2
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink()
            except OSError:
                pass
    print(f"OK: aprovisionadas {len(secrets)} credencial(es) en {args.dest} (permisos 600; directorio 700).")
    print("Variables (sin valores): " + ", ".join(sorted(secrets)))
    disabled = sorted(set(secrets) & DISABLED_NAMES)
    if disabled:
        print("DESHABILITADAS (conservadas, no usar como proveedor): " + ", ".join(disabled))
    print("Referencias para registrar en FAMR: " + ", ".join(f"env:{n}" for n in sorted(secrets) if n not in DISABLED_NAMES))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
