#!/usr/bin/env python3
"""Pruebas del CLI scripts/selective-context.py mediante subprocess.

Comprueba: JSON puro en stdout, mensajes en stderr, selección por rol y
tarea, contenido íntegro sin recortar, SHA-256 correcto, preservación de
encabezados ``##``, fallback seguro, límite de 3 y ausencia de rutas
hardcodeadas (funciona desde cualquier cwd con ``--skills-dir`` temporal).
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "selective-context.py"

LONG_BUILD_REPAIR = "\n".join([
    "---",
    "name: build-repair",
    "description: Repara el sistema de construcción del proyecto, ejecuta las verificaciones de tests y corrige fallos con evidencia real.",
    "---",
    "",
    "# Reparación de la batería de tests",
    "",
    "## Objetivo",
    "",
    "Cerrar el ciclo ejecutar, leer el fallo, corregir y volver a ejecutar con evidencia real del proyecto.",
] + [
    f"Línea de relleno número {index} con contenido extenso para superar cualquier recorte de longitud arbitrario."
    for index in range(1, 58)
] + [
    "## Límite de intentos",
    "",
    "Tres intentos por defecto; si el error se repite, cambia de hipótesis o escala y repórtalo.",
    "",
]) + "\n"

DEPLOY_CLOUD = "\n".join([
    "---",
    "name: deploy-cloud",
    "description: Publica la aplicación en la nube con despliegues reversibles y verificación posterior.",
    "---",
    "",
    "# Despliegue en la nube",
    "",
    "## Procedimiento",
    "",
    "Comprueba el estado del despliegue antes y después de publicar.",
    "",
])

DOCS_WRITER = "\n".join([
    "---",
    "name: docs-writer",
    "description: Redacta y actualiza la documentación del proyecto en los ficheros previstos.",
    "---",
    "",
    "# Documentación",
    "",
    "## Estilo",
    "",
    "Escribe en español claro con evidencia y límites explícitos.",
    "",
])


def make_skill(skills_dir: Path, skill_id: str, content: str) -> Path:
    directory = skills_dir / skill_id
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "SKILL.md"
    path.write_text(content, encoding="utf-8")
    return path


def run_cli(*args: str, cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True, text=True, cwd=str(cwd) if cwd else None)


def run_with_catalog(skills_dir: Path, task: str, role: str = "tester") -> subprocess.CompletedProcess:
    return run_cli("--role", role, "--task", task, "--skills-dir", str(skills_dir))


def build_basic_catalog(skills_dir: Path) -> None:
    make_skill(skills_dir, "build-repair", LONG_BUILD_REPAIR)
    make_skill(skills_dir, "deploy-cloud", DEPLOY_CLOUD)
    make_skill(skills_dir, "docs-writer", DOCS_WRITER)


def test_selects_by_role_and_task_with_full_content() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-basic-") as tmp:
        skills_dir = Path(tmp) / "skills"
        build_basic_catalog(skills_dir)
        task = "Ejecuta la batería de tests y corrige el build roto del proyecto."
        result = run_with_catalog(skills_dir, task, role="implementer")
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "selected"
        assert payload["fallback"] is False
        assert payload["role"] == "implementer"
        assert payload["taskSha256"] == hashlib.sha256(task.encode("utf-8")).hexdigest()
        # La tarea cruda no viaja en la salida, solo su hash (coincidencias
        # parciales dentro del contenido del skill son evidencia legítima).
        assert "Ejecuta la batería de tests y corrige el build roto del proyecto." not in result.stdout
        assert result.stderr.strip(), "los mensajes informativos deben ir a stderr"
        assert len(payload["selected"]) <= 3
        assert any(item["id"] == "build-repair" for item in payload["selected"])
        selected = next(item for item in payload["selected"] if item["id"] == "build-repair")
        # Contenido íntegro: exactamente el texto del fichero, sin recortes.
        original = (skills_dir / "build-repair" / "SKILL.md").read_text(encoding="utf-8")
        assert selected["content"] == original
        assert len(selected["content"]) > 120
        assert selected["content"].count("\n") > 50
        assert "## Objetivo" in selected["content"]
        assert "## Límite de intentos" in selected["content"]
        assert selected["lineCount"] == len(original.rstrip("\n").split("\n"))
        assert selected["lineStart"] == 1 and selected["lineEnd"] == selected["lineCount"]
        assert selected["sha256"] == hashlib.sha256(original.encode("utf-8")).hexdigest()
        # Referencias de TODO el catálogo, verificables y sin contenido.
        reference_ids = [item["id"] for item in payload["references"]]
        # Orden determinista: puntuación descendente y, a igualdad, id.
        assert reference_ids == ["build-repair", "docs-writer", "deploy-cloud"]
        for reference in payload["references"]:
            assert reference["sha256"]
            assert reference["lineCount"] > 0
            assert "content" not in reference


def test_deterministic_output() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-det-") as tmp:
        skills_dir = Path(tmp) / "skills"
        build_basic_catalog(skills_dir)
        task = "Corrige el build y vuelve a ejecutar los tests del proyecto."
        first = run_with_catalog(skills_dir, task)
        second = run_with_catalog(skills_dir, task)
        assert first.returncode == 0 and second.returncode == 0
        assert first.stdout == second.stdout


def test_no_hardcoded_home_path() -> None:
    source = SCRIPT.read_text(encoding="utf-8")
    assert "/home/" not in source
    with tempfile.TemporaryDirectory(prefix="selective-context-cwd-") as tmp:
        skills_dir = Path(tmp) / "skills"
        build_basic_catalog(skills_dir)
        # Cwd distinto del repositorio: la ejecución sigue funcionando.
        result = run_cli("--role", "tester", "--task", "Corrige el build roto y ejecuta los tests.",
                         "--skills-dir", str(skills_dir), cwd=Path(tmp))
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["mode"] == "selected"


def test_safe_fallback_on_no_match() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-nomatch-") as tmp:
        skills_dir = Path(tmp) / "skills"
        build_basic_catalog(skills_dir)
        result = run_with_catalog(skills_dir, "Prepara un pastel de chocolate con nata.")
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "full"
        assert payload["fallback"] is True
        assert payload["selected"] == []
        assert "sin_coincidencias" in payload["reason"]


def test_safe_fallback_on_insufficient_score() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-weak-") as tmp:
        skills_dir = Path(tmp) / "skills"
        make_skill(skills_dir, "weak-skill", "\n".join([
            "---",
            "name: weak-skill",
            "description: Trata la palabra zeta de forma aislada y sin más contexto.",
            "---",
            "",
            "# Zeta",
            "",
        ]) + "\n")
        result = run_with_catalog(skills_dir, "Explica zeta.")
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "full"
        assert "puntuacion_insuficiente" in payload["reason"]


def test_safe_fallback_on_ambiguous_cut() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-tie-") as tmp:
        skills_dir = Path(tmp) / "skills"

        def tie_skill(skill_id: str, token: str) -> None:
            make_skill(skills_dir, skill_id, "\n".join([
                "---",
                f"name: {skill_id}",
                f"description: Tema {token} documentado para la prueba de empate.",
                "---",
                "",
                f"# {token}",
                "",
            ]) + "\n")

        tie_skill("alpha", "alpha")
        tie_skill("beta", "beta")
        tie_skill("gamma", "gamma")
        tie_skill("gamma-two", "gamma")
        result = run_with_catalog(skills_dir, "alpha beta gamma")
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "full"
        assert "empate_en_corte" in payload["reason"]


def test_maximum_three_skills_with_clean_cut() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-max-") as tmp:
        skills_dir = Path(tmp) / "skills"

        def strong(skill_id: str, token: str) -> None:
            make_skill(skills_dir, skill_id, "\n".join([
                "---",
                f"name: {skill_id}",
                f"description: Cubre el tema {token} de principio a fin.",
                "---",
                "",
                f"# {token}",
                "",
            ]) + "\n")

        def weak(skill_id: str, token: str, filler: str) -> None:
            make_skill(skills_dir, skill_id, "\n".join([
                "---",
                f"name: {skill_id}-alias",
                f"description: {filler} mención suelta de {token}.",
                "---",
                "",
            ]) + "\n")

        strong("alpha", "alpha")
        strong("beta", "beta")
        strong("gamma", "gamma")
        weak("delta", "delta", "Cuarto")
        weak("epsilon", "epsilon", "Quinto")
        result = run_with_catalog(skills_dir, "alpha beta gamma delta epsilon")
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "selected"
        assert len(payload["selected"]) == 3
        assert [item["id"] for item in payload["selected"]] == ["alpha", "beta", "gamma"]
        assert payload["references"][0]["score"] >= payload["references"][-1]["score"]


def test_empty_catalog_falls_back() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-empty-") as tmp:
        skills_dir = Path(tmp) / "skills"
        skills_dir.mkdir()
        result = run_with_catalog(skills_dir, "Ejecuta los tests del proyecto.")
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload["mode"] == "full"
        assert "catalogo_vacio" in payload["reason"]


def test_usage_and_read_errors_exit_two() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-err-") as tmp:
        base = Path(tmp)
        no_task = run_cli("--role", "tester", "--skills-dir", str(tmp))
        assert no_task.returncode == 2
        both = run_cli("--role", "tester", "--task", "a", "--task-file", str(base / "t.txt"))
        assert both.returncode == 2
        missing_file = run_cli("--role", "tester", "--task-file", str(base / "nope.txt"))
        assert missing_file.returncode == 2
        missing_dir = run_cli("--role", "tester", "--task", "tests", "--skills-dir", str(base / "no-such-dir"))
        assert missing_dir.returncode == 2
        assert missing_dir.stderr.strip()


def test_task_file_input() -> None:
    with tempfile.TemporaryDirectory(prefix="selective-context-file-") as tmp:
        skills_dir = Path(tmp) / "skills"
        build_basic_catalog(skills_dir)
        task_file = Path(tmp) / "task.txt"
        task_file.write_text("Corrige el build roto y ejecuta los tests del proyecto.", encoding="utf-8")
        result = run_cli("--role", "tester", "--task-file", str(task_file), "--skills-dir", str(skills_dir))
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["mode"] == "selected"


def main() -> int:
    tests = [
        test_selects_by_role_and_task_with_full_content,
        test_deterministic_output,
        test_no_hardcoded_home_path,
        test_safe_fallback_on_no_match,
        test_safe_fallback_on_insufficient_score,
        test_safe_fallback_on_ambiguous_cut,
        test_maximum_three_skills_with_clean_cut,
        test_empty_catalog_falls_back,
        test_usage_and_read_errors_exit_two,
        test_task_file_input,
    ]
    for test in tests:
        test()
        print(f"OK {test.__name__}")
    print(f"{len(tests)}/{len(tests)} pruebas superadas.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
