#!/usr/bin/env python3
"""Selección determinista de skills por rol y tarea (contexto selectivo).

Herramienta portable y determinista que Lee el catálogo real de skills
(subdirectorios con ``SKILL.md``), puntúa cada skill con evidencia léxica
derivada del rol y de la tarea, y adjunta únicamente el contenido íntegro
de las skills cuya selección es demostrable.

Reglas de seguridad:
- La selección solo se emite con evidencia suficiente (puntuación mínima y
  corte de 3 sin empate). En caso contrario se declara ``mode: "full"``,
  ``fallback: true`` y un motivo explícito, sin recortar nada.
- Nunca se recorta el contenido adjunto (ni a 3 líneas ni a 120 caracteres):
  la evidencia viaja íntegra, con ruta, líneas reales y SHA-256.
- Todo el catálogo recibe referencias verificables (id, ruta, SHA-256,
  número de líneas) aunque no se adjunte su contenido.

Interfaz:
- stdout: exclusivamente JSON válido (por defecto compacto; ``--pretty``
  para sangrado).
- stderr: mensajes informativos.
- exit 0: ejecución correcta (incluido el fallback seguro).
- exit 2: error de uso o de lectura.

Esta herramienta no guarda la tarea cruda en la salida (solo su SHA-256).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import unicodedata
from pathlib import Path

# Directorio de skills por defecto: derivado de la ubicación del propio
# script (raíz de la fábrica). NUNCA una ruta absoluta con el usuario.
DEFAULT_SKILLS_DIR = Path(__file__).resolve().parent.parent / ".opencode" / "skills"

MAX_SELECTED = 3
MIN_TOP_SCORE = 6
MIN_SELECTED_SCORE = 3
SELECTION_VERSION = 1

_TOKEN_RE = re.compile(r"[a-z0-9]+")

# Palabras vacías (español e inglés, sin acentos, 3+ caracteres).
STOPWORDS = frozenset({
    "que", "los", "las", "del", "una", "uno", "unos", "unas", "para", "con",
    "por", "como", "este", "esta", "estos", "estas", "eso", "ese", "esa",
    "esos", "esas", "mas", "pero", "sin", "sobre", "entre", "desde", "hasta",
    "cuando", "donde", "cual", "cuales", "todo", "toda", "todos", "todas",
    "hay", "ser", "son", "fue", "the", "and", "for", "with", "not", "are",
    "was", "this", "that", "from", "have", "has", "will", "you", "your",
    "use", "using", "its", "their", "than", "then", "when", "what", "which",
    "into", "per",
})

_HEADER_RE = re.compile(r"^(#{1,2})\s+(.+?)\s*#*\s*$")
_FENCE_RE = re.compile(r"^\s*(```|~~~)")


def strip_accents(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def tokenize(text: str) -> list:
    """Tokens normalizados (minúsculas, sin acentos, >=3, sin stopwords)."""
    lowered = strip_accents(text).lower()
    return [t for t in _TOKEN_RE.findall(lowered) if len(t) >= 3 and t not in STOPWORDS]


def _singular(token: str) -> str:
    if len(token) >= 4 and token.endswith("s"):
        return token[:-1]
    return token


def field_token_set(text: str) -> frozenset:
    tokens = set(tokenize(text))
    return frozenset(tokens | {_singular(t) for t in tokens if len(t) >= 4})


def token_matches(field: frozenset, token: str) -> bool:
    if token in field:
        return True
    if len(token) >= 4 and token.endswith("s") and _singular(token) in field:
        return True
    return False


def parse_frontmatter(content: str) -> dict:
    """Extrae ``name`` y ``description`` del frontmatter YAML simple."""
    meta = {"name": "", "description": ""}
    lines = content.split("\n")
    if not lines or lines[0].strip() != "---":
        return meta
    for line in lines[1:]:
        stripped = line.strip()
        if stripped == "---":
            break
        match = re.match(r"^(name|description)\s*:\s*(.*)$", stripped)
        if match and not meta[match.group(1)]:
            meta[match.group(1)] = match.group(2).strip().strip('"').strip("'")
    return meta


def extract_headers(content: str) -> list:
    """Encabezados ``#`` y ``##`` en orden de documento, ignorando el
    frontmatter y el interior de bloques de código cercados."""
    headers = []
    in_frontmatter = False
    in_fence = False
    fence_marker = None
    for index, line in enumerate(content.split("\n")):
        stripped = line.strip()
        if index == 0 and stripped == "---":
            in_frontmatter = True
            continue
        if in_frontmatter:
            if stripped == "---":
                in_frontmatter = False
            continue
        fence_match = _FENCE_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            if not in_fence:
                in_fence = True
                fence_marker = marker
            elif marker == fence_marker:
                in_fence = False
                fence_marker = None
            continue
        if in_fence:
            continue
        header_match = _HEADER_RE.match(line)
        if header_match:
            headers.append(header_match.group(2).strip())
    return headers


def count_lines(content: str) -> int:
    stripped = content.rstrip("\n")
    if not stripped:
        return 0
    return len(stripped.split("\n"))


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def build_entry(skill_id: str, skill_path: str, content: str) -> dict:
    meta = parse_frontmatter(content)
    headers = extract_headers(content)
    return {
        "id": skill_id,
        "path": skill_path,
        "name": meta["name"] or skill_id,
        "description": meta["description"],
        "content": content,
        "sha256": sha256_hex(content),
        "lineCount": count_lines(content),
        "id_tokens": field_token_set(skill_id),
        "name_tokens": field_token_set(meta["name"] or skill_id),
        "description_tokens": field_token_set(meta["description"]),
        "header_tokens": field_token_set("\n".join(headers)),
    }


def relative_posix(path: Path, start: Path) -> str:
    try:
        relative = path.relative_to(start)
    except ValueError:
        return str(path).replace(os.sep, "/")
    return relative.as_posix()


def read_catalog(skills_dir: Path) -> list:
    """Lee el catálogo real: subdirectorios con SKILL.md, ordenados por id."""
    if not skills_dir.is_dir():
        raise FileNotFoundError(f"El directorio de skills no existe o no es un directorio: {skills_dir}")
    entries = []
    base = skills_dir.parent.parent
    for child in sorted(skills_dir.iterdir(), key=lambda item: item.name):
        skill_md = child / "SKILL.md"
        if not child.is_dir() or not skill_md.is_file():
            continue
        content = skill_md.read_text(encoding="utf-8")
        entries.append(build_entry(child.name, relative_posix(skill_md, base), content))
    return entries


def _score_entry(entry: dict, unique_tokens: list) -> int:
    score = 0
    for token in unique_tokens:
        if token_matches(entry["id_tokens"], token):
            score += 3
        if token_matches(entry["name_tokens"], token):
            score += 2
        if token_matches(entry["description_tokens"], token):
            score += 2
        if token_matches(entry["header_tokens"], token):
            score += 1
    return score


def select_skills(catalog: list, role: str, task: str) -> dict:
    """Selección determinista por rol y tarea, con fallback seguro.

    Puntuación léxica: cada token único de rol+tarea suma 3 si coincide con
    el id, 2 con el nombre, 2 con la descripción y 1 con los encabezados.
    La selección solo es segura si la mejor puntuación alcanza el mínimo y
    el corte de 3 no cae sobre un empate.
    """
    task_sha256 = sha256_hex(task)
    unique_tokens = list(dict.fromkeys(tokenize(role + " " + task)))
    scored = [{"entry": entry, "score": _score_entry(entry, unique_tokens)} for entry in catalog]
    scored.sort(key=lambda item: (-item["score"], item["entry"]["id"]))
    references = [
        {
            "id": item["entry"]["id"],
            "path": item["entry"]["path"],
            "sha256": item["entry"]["sha256"],
            "lineCount": item["entry"]["lineCount"],
            "score": item["score"],
        }
        for item in scored
    ]

    def payload(mode, fallback, reason, selected):
        return {
            "version": SELECTION_VERSION,
            "mode": mode,
            "fallback": fallback,
            "reason": reason,
            "role": role,
            "taskSha256": task_sha256,
            "selected": selected,
            "references": references,
        }

    if not catalog:
        return payload("full", True, "catalogo_vacio: no se pudo leer ninguna skill del directorio de skills.", [])
    if not scored or all(item["score"] == 0 for item in scored):
        return payload("full", True, "sin_coincidencias: ningún token del rol o de la tarea coincide con el catálogo.", [])
    top = scored[0]["score"]
    if top < MIN_TOP_SCORE:
        return payload(
            "full", True,
            f"puntuacion_insuficiente: la mejor puntuación ({top}) está por debajo del mínimo ({MIN_TOP_SCORE}).",
            [])
    candidates = [item for item in scored if item["score"] >= MIN_SELECTED_SCORE][:MAX_SELECTED]
    if len(scored) > MAX_SELECTED and len(candidates) == MAX_SELECTED \
            and scored[MAX_SELECTED - 1]["score"] == scored[MAX_SELECTED]["score"]:
        return payload(
            "full", True,
            "empate_en_corte: hay empate de puntuación en el límite de 3 skills; la selección no es demostrable.",
            [])
    selected = [
        {
            "id": item["entry"]["id"],
            "path": item["entry"]["path"],
            "name": item["entry"]["name"],
            "description": item["entry"]["description"],
            "content": item["entry"]["content"],
            "lineStart": 1,
            "lineEnd": item["entry"]["lineCount"],
            "lineCount": item["entry"]["lineCount"],
            "sha256": item["entry"]["sha256"],
            "score": item["score"],
        }
        for item in candidates
    ]
    reason = (
        f"seleccion_demostrable: mejor puntuación {top} >= {MIN_TOP_SCORE} "
        f"y corte de {MAX_SELECTED} sin empate."
    )
    return payload("selected", False, reason, selected)


def info_message(selection: dict) -> str:
    parts = [f"mode={selection['mode']}", f"fallback={str(selection['fallback']).lower()}"]
    if selection["selected"]:
        parts.append("skills=" + ",".join(
            f"{item['id']}[sha256:{item['sha256']}]" for item in selection["selected"]))
    else:
        parts.append("motivo=" + selection["reason"])
    return "[selective-context] " + " ".join(parts)


def build_payload(catalog: list, role: str, task: str) -> dict:
    return select_skills(catalog, role, task)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="selective-context.py",
        description="Selección determinista de skills por rol y tarea (JSON en stdout).")
    parser.add_argument("--role", default="", help="Identificador del rol/especialista (opcional).")
    parser.add_argument("--task", default=None, help="Texto de la tarea (mutuamente excluyente con --task-file).")
    parser.add_argument("--task-file", default=None, help="Fichero de texto con la tarea (UTF-8).")
    parser.add_argument("--skills-dir", default=None,
                        help="Directorio de skills; por defecto <raíz de la fábrica>/.opencode/skills.")
    parser.add_argument("--pretty", action="store_true", help="JSON con sangría de 2 espacios.")
    args = parser.parse_args(argv)

    if args.task and args.task_file:
        parser.error("--task y --task-file son mutuamente excluyentes.")
        return 2
    if not args.task and not args.task_file:
        parser.error("Debes indicar la tarea con --task o --task-file.")
        return 2

    if args.task_file:
        try:
            task = Path(args.task_file).read_text(encoding="utf-8")
        except OSError as error:
            print(f"[selective-context] Error de lectura de --task-file: {error}", file=sys.stderr)
            return 2
    else:
        task = args.task

    skills_dir = Path(args.skills_dir) if args.skills_dir else DEFAULT_SKILLS_DIR
    try:
        catalog = read_catalog(skills_dir)
    except (OSError, UnicodeError) as error:
        print(f"[selective-context] Error de lectura del catálogo de skills: {error}", file=sys.stderr)
        return 2

    selection = build_payload(catalog, args.role, task)
    sys.stdout.write(json.dumps(selection, ensure_ascii=False, indent=2 if args.pretty else None) + "\n")
    print(info_message(selection), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
