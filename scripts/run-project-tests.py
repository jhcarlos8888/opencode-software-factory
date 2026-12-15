#!/usr/bin/env python3
"""Harness reproducible de pruebas para proyectos Python (P0 harness).

Ejecuta la suite en un SUBPROCESO fresco (jamás en este proceso: los módulos
importados quedarían cacheados en sys.modules y una segunda corrida en el
mismo proceso vería código viejo — defecto del guion de aceptación de doc 36,
no de la fábrica). Sin bytecode (-B / PYTHONDONTWRITEBYTECODE) y borrando los
__pycache__ previos bajo la raíz de pruebas, para que ningún .pyc obsoleto
enmascare ediciones del agente.

Emite por stdout un manifiesto JSON: comando exacto, cwd, entorno relevante
(sin secretos), sha256 de los .py de la raíz de pruebas, ids por prueba con
estado terminal, conteos, exit code y marcas de tiempo. El exit code del
script es el de unittest (convergencia honesta: nunca maquillar un fallo).

Uso:
  run-project-tests.py --project <dir> [--start-dir <dir>] [--pattern 'test_*.py']
"""
import argparse
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import time

STATUS_LINE = re.compile(r"^(test_\w+) \(([\w.]+)\) \.\.\. (ok|FAIL|ERROR|skipped.*)$")


def sha256_of(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True, type=pathlib.Path)
    ap.add_argument("--start-dir", type=pathlib.Path, default=None)
    ap.add_argument("--pattern", default="test_*.py")
    ap.add_argument("--python", default=sys.executable or "python3")
    args = ap.parse_args()

    project = args.project.resolve()
    start_dir = (args.start_dir or project).resolve()
    if not project.is_dir() or not start_dir.is_dir():
        print(json.dumps({"error": "project/start-dir no es directorio", "project": str(project), "startDir": str(start_dir)}))
        return 2

    # Sin bytecode obsoleto: borrar __pycache__ previos bajo start_dir.
    pycache_removed = 0
    for pc in sorted(start_dir.rglob("__pycache__")):
        removed = sum(1 for _ in pc.glob("*.pyc"))
        if removed:
            for f in pc.glob("*.pyc"):
                f.unlink()
            pycache_removed += removed

    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.pop("PYTHONPATH", None)
    env["PYTHONPATH"] = str(project)

    command = [args.python, "-B", "-m", "unittest", "discover", "-s", str(start_dir), "-t", str(start_dir), "-p", args.pattern, "-v"]
    started = time.time()
    started_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started))
    proc = subprocess.run(command, cwd=str(project), env=env, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=1800)
    duration_ms = int((time.time() - started) * 1000)

    tests = []
    for line in (proc.stderr or "").splitlines():
        m = STATUS_LINE.match(line.strip())
        if not m:
            continue
        status = m.group(3)
        qualified = m.group(2)
        test_id = qualified if qualified.endswith("." + m.group(1)) else f"{qualified}.{m.group(1)}"
        tests.append({
            "id": test_id,
            "status": "skipped" if status.startswith("skipped") else status,
        })
    counts = {"ran": len(tests),
              "ok": sum(1 for t in tests if t["status"] == "ok"),
              "failures": sum(1 for t in tests if t["status"] == "FAIL"),
              "errors": sum(1 for t in tests if t["status"] == "ERROR"),
              "skipped": sum(1 for t in tests if t["status"] == "skipped")}

    files = {}
    for py in sorted(start_dir.rglob("*.py")):
        if "__pycache__" in py.parts:
            continue
        files[str(py.relative_to(project))] = sha256_of(py)

    manifest = {
        "tool": "run-project-tests.py",
        "command": command,
        "cwd": str(project),
        "startDir": str(start_dir),
        "pattern": args.pattern,
        "environment": {"PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": str(project), "PYTHON": args.python},
        "startedAt": started_at,
        "durationMs": duration_ms,
        "exitCode": proc.returncode,
        "pycacheRemoved": pycache_removed,
        "files": files,
        "tests": tests,
        "counts": counts,
        "outputTail": ((proc.stderr or "") + (proc.stdout or ""))[-4000:],
    }
    print(json.dumps(manifest, indent=2, ensure_ascii=False))
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main())
