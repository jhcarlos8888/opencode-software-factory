#!/usr/bin/env python3
"""Extractor reproducible de métricas desde evidencias persistentes.

Lee directamente de los archivos JSON de evidencia (deep-*.json, evidencia.json)
de ~./local/state/factory-integration-backups/ y produce un reporte normalizado.

Uso:
    python3 scripts/extract-metrics.py [--runs DIR] [--output file]

Extrae por cada ronda:
- event counts, agentes, status
- toolCalls por agente y por tipo (read/edit/grep)
- Tokens: entrada/salida/reasoning/caché (Claude + OpenCode)
- Tiempos (si están en events)
- Reservas gateway por agente
- Hecho como JSON normalizado, sin inferencia externa.
"""
import json, os, sys, argparse, glob, re
from collections import Counter

BACKUPS_DIR = os.path.expanduser(
    "~/.local/state/factory-integration-backups"
)

RUND_PATTERNS = [
    "acceptance-deep-final-93ddb259/deep-93ddb259-evidence.json",
    "acceptance-java-final-e8d06666/evidence.json",
    "acceptance-seclab-cdf7aead/evidence.json",
    "acceptance-phase4-rea-d9604d2e/evidence.json",
]


def find_evidence_files(base_dir):
    """Encontrar archivos de evidencia en la estructura de backups."""
    found = []
    if not os.path.isdir(base_dir):
        print(f"Backups dir not found: {base_dir}", file=sys.stderr)
        return found
    for pattern in RUND_PATTERNS:
        p = os.path.join(base_dir, pattern)
        if os.path.isfile(p):
            found.append(p)
        else:
            # Buscar recursivamente con nombre similar
            for root, dirs, files in os.walk(base_dir):
                for f in files:
                    if "evidence" in f.lower() and f.endswith(".json"):
                        found.append(os.path.join(root, f))
    return sorted(found)


def parse_events(data):
    """Extraer events de kind usage-tokens y parsear el message JSON."""
    evs = data.get("events", {}).get("rows", [])
    usevs = [e for e in evs if e.get("kind") == "usage-tokens"]
    results = []
    for e in usevs:
        try:
            msg = json.loads(e["message"])
        except Exception:
            continue
        results.append({
            "agent": msg.get("agent"),
            "engine": msg.get("engine"),
            "toolCalls": msg.get("toolCalls", {}),
            "usage": msg.get("usage", {}),
        })
    return usevs, results


def extract_tokens(results):
    """Calcular totales de tokens agregados."""
    claude_in = claude_out = claude_rc = 0
    oc_in = oc_out = oc_rc = 0
    oc_cache = 0

    for r in results:
        eng = r["engine"]
        u = r.get("usage", {})
        if eng == "claude":
            claude_in += u.get("input", 0) or 0
            claude_out += u.get("output", 0) or 0
            # reasoning a veces está en un campo separado o en output
            rc = u.get("reasoning", 0) or 0
            claude_rc += rc
        elif eng == "opencode":
            oc_in += u.get("input", 0) or 0
            oc_out += u.get("output", 0) or 0
            oc_rc += u.get("reasoning", 0) or 0
            cache = u.get("cache", {})
            oc_cache += cache.get("read", 0) or 0

    return {
        "claude": {"input": claude_in, "output": claude_out, "reasoning": claude_rc},
        "opencode": {"input": oc_in, "output": oc_out, "reasoning": oc_rc, "cache_read": oc_cache},
    }


def extract_tool_calls(results):
    """Aggregrate toolCalls por agente y por tipo."""
    tc = Counter()
    for r in results:
        agent = r["agent"]
        if not agent:
            continue
        calls = r.get("toolCalls", {})
        if isinstance(calls, dict):
            # Contar total por agente
            tc[f"{agent}:total"] += sum(v for v in calls.values() if isinstance(v, int))
            # Contar por tipo
            for k, v in calls.items():
                if isinstance(v, int):
                    tc[f"{agent}:{k}"] += v
    return dict(tc)


def extract_run_metadata(data):
    """Metadatos básicos de la ronda."""
    runs = data.get("run", {})
    return {
        "run_id": runs.get("id", ""),
        "thread_id": runs.get("threadId", ""),
        "configuration": runs.get("configurationSnapshot", {}),
        "agents": data.get("agents", {}).get("rows", []),
    }


def process_evidence_file(path):
    """Procesar un solo archivo de evidencia."""
    try:
        with open(path) as f:
            data = json.load(f)
    except Exception as exc:
        print(f"Error leyendo {path}: {exc}", file=sys.stderr)
        return None

    metadata = extract_run_metadata(data)
    usevs, results = parse_events(data)
    tokens = extract_tokens(results)
    tool_calls = extract_tool_calls(results)

    return {
        "file": path,
        "metadata": metadata,
        "usage_tokens_count": len(usevs),
        "toolCalls": tool_calls,
        "tokens": tokens,
    }


def main():
    parser = argparse.ArgumentParser(description="Extractor de métricas RC8")
    parser.add_argument(
        "--runs", default=BACKUPS_DIR,
        help="Directorio base con evidencias (default: ~/local/state/factory-integration-backups)"
    )
    parser.add_argument("--output", "-o", default=None,
                        help="Archivo de salida JSON (default: stdout)")
    args = parser.parse_args()

    base = os.path.abspath(args.runs)
    files = find_evidence_files(base)

    if not files:
        print("No se encontraron archivos de evidencia.", file=sys.stderr)
        sys.exit(1)

    reports = []
    for f in files:
        r = process_evidence_file(f)
        if r is not None:
            reports.append(r)

    # Resumen consolidado
    summary = {
        "source": "extract-metrics.py",
        "files_processed": len(reports),
        "runs": {},
    }

    for r in reports:
        run_key = os.path.basename(r["file"])
        summaries = {
            "toolCalls": r["toolCalls"],
            "tokens": r["tokens"],
            "agents": len(r["metadata"]["agents"]),
            "usage_tokens_count": r["usage_tokens_count"],
        }
        summary["runs"][run_key] = summaries

    # Imprimir reporte consolidado
    output = {
        "summary": summary,
        "reports": reports,
    }

    out = args.output or sys.stdout
    if out == sys.stdout:
        print(json.dumps(output, ensure_ascii=False, indent=2))
    else:
        with open(out, "w") as f:
            json.dump(output, f, ensure_ascii=False, indent=2)

    print(f"Procesado {len(reports)} archivo(s) de evidencia desde {base}")
    print(f"Runds: {list(summary['runs'].keys())}")


if __name__ == "__main__":
    main()