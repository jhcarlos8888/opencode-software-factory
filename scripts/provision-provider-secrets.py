#!/usr/bin/env python3
"""Aprovisionamiento local de secretos de proveedor (Fase B/§5) — canal del OPERADOR.

Lee un archivo de claves FUERA del repo (p. ej. ~/Downloads/Keys.txt, 600) y
escribe ~/.config/software-factory/secrets/providers.env (dir 700, archivo
600) con referencias env: Las claves jamás se imprimen (ni valores ni
longitudes): la salida solo lista NOMBRES de variables escritos.

Formatos de origen aceptados:
  - Parejas etiqueta/clave: una línea de etiqueta ("OpenRouter") y la línea
    siguiente no vacía con la clave en claro.
  - Líneas KEY=valor o KEY: valor con KEY en mayúsculas [A-Z0-9_].

Mapeo por defecto de etiquetas: OpenRouter->OPENROUTER_API_KEY,
Groq->GROQ_API_KEY, Nvidia/NVIDIA->NVIDIA_API_KEY,
OpenCode->OPENCODE_GO_API_KEY. Otras etiquetas se guardan como
FACTORY_PROVIDER_KEY_<SLUG> salvo --map PREFIJO=ENV_NAME repetible.
No sobrescribe el destino sin --force. El archivo origen no se modifica.
"""
from __future__ import annotations

import argparse
import os
import pathlib
import re
import sys

DEFAULT_DEST = pathlib.Path.home() / ".config" / "software-factory" / "secrets" / "providers.env"
DEFAULT_MAP = {
    "openrouter": "OPENROUTER_API_KEY",
    "groq": "GROQ_API_KEY",
    "nvidia": "NVIDIA_API_KEY",
    "nvida": "NVIDIA_API_KEY",
    "opencode": "OPENCODE_GO_API_KEY",
    "open": "OPENROUTER_API_KEY",  # solo si no casa openrouter/opencode (orden por longitud)
}
ENV_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{2,63}$")
KEYVAL_RE = re.compile(r"^([A-Z][A-Z0-9_]{2,63})\s*[:=]\s*(\S+)\s*$")


def slug(label: str) -> str:
    slugified = re.sub(r"[^A-Z0-9]+", "_", label.upper()).strip("_")[:40]
    return slugified or "SIN_ETIQUETA"


def valid_value(value: str) -> bool:
    return bool(value) and all(not c.isspace() and c not in "\"'`$\\" for c in value)


def parse_source(text: str, extra_map: dict[str, str]) -> dict[str, str]:
    """Devuelve {ENV_NAME: valor}. Nunca registra valores."""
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
        if m and (line.split("=")[0].split(":")[0].strip().upper() == m.group(1)):
            name, value = m.group(1), m.group(2)
            if ENV_NAME_RE.match(name) and valid_value(value):
                out[name] = value
            continue
        # Línea de etiqueta: la clave es la siguiente línea no vacía sin
        # espacios (una sola palabra). Si la siguiente línea parece otra
        # etiqueta (varias palabras), esta etiqueta queda sin clave.
        j = i
        while j < len(lines) and not lines[j]:
            j += 1
        if j >= len(lines):
            break
        candidate = lines[j]
        if any(c.isspace() for c in candidate):
            continue
        if not valid_value(candidate):
            continue
        # Etiquetas pueden ser multi-palabra («Open Router»): se normaliza la
        # línea completa (minúsculas, sin no alfanuméricos) y los prefijos más
        # largos mandan (openrouter/opencode antes que un genérico «open»).
        label_norm = re.sub(r"[^a-z0-9]+", "", line.lower())
        env_name = None
        for prefix, target in sorted(mapping.items(), key=lambda kv: -len(kv[0])):
            if label_norm.startswith(prefix):
                env_name = target
                break
        if env_name is None:
            env_name = "FACTORY_PROVIDER_KEY_" + slug(line.split()[0])
        if env_name in out:
            raise ValueError(f"Nombre de variable duplicado en el origen: {env_name}")
        out[env_name] = candidate
        i = j + 1
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", type=pathlib.Path, default=pathlib.Path.home() / "Downloads" / "Keys.txt")
    ap.add_argument("--dest", type=pathlib.Path, default=DEFAULT_DEST)
    ap.add_argument("--map", action="append", default=[], metavar="PREFIJO=ENV_NAME",
                    help="Mapeo etiqueta->variable adicional (repetible).")
    ap.add_argument("--force", action="store_true", help="Sobrescribir el destino si existe.")
    args = ap.parse_args(argv)

    extra_map: dict[str, str] = {}
    for item in args.map:
        if "=" not in item:
            ap.error(f"--map debe tener forma PREFIJO=ENV_NAME: {item!r}")
        prefix, env_name = item.split("=", 1)
        if not ENV_NAME_RE.match(env_name):
            ap.error(f"ENV_NAME inválido en --map: {env_name!r}")
        extra_map[prefix.strip().lower()] = env_name

    if args.dest.exists() and not args.force:
        print("RECHAZADO: el destino ya existe; usa --force para sobrescribirlo "
              "(el contenido actual no se muestra).", file=sys.stderr)
        return 2
    if args.dest.is_symlink():
        print("RECHAZADO: el destino es un enlace simbólico; fail-closed.", file=sys.stderr)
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
    dest_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(dest_dir, 0o700)
    except OSError:
        pass
    if dest_dir.is_symlink():
        print("RECHAZADO: el directorio destino contiene enlaces simbólicos; fail-closed.", file=sys.stderr)
        return 2

    tmp = args.dest.with_suffix(".tmp")
    body = "".join(f"{name}={value}\n" for name, value in sorted(secrets.items()))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, body.encode())
    finally:
        os.close(fd)
    os.chmod(tmp, 0o600)
    os.replace(tmp, args.dest)
    os.chmod(args.dest, 0o600)
    print(f"OK: aprovisionadas {len(secrets)} credencial(es) en {args.dest} (permisos 600; directorio 700).")
    print("Variables (sin valores): " + ", ".join(sorted(secrets)))
    print("Referencias para registrar en FAMR: " + ", ".join(f"env:{n}" for n in sorted(secrets)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
