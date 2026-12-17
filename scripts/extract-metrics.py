#!/usr/bin/env python3
"""Extractor reproducible de métricas desde evidencias persistentes de la fábrica.

Lee los archivos JSON de evidencia (p. ej. ``deep-*-evidence.json``,
``evidence.json``) del directorio por defecto
``~/.local/state/factory-integration-backups/`` y produce un reporte JSON
normalizado (stdout o ``--output``), sin inferencia externa.

Uso:
    python3 scripts/extract-metrics.py [--runs DIR] [--output FILE]

Comportamiento de salida:
- Con ``--output``: el archivo recibe SOLO JSON; stdout no recibe nada.
- Sin ``--output``: stdout es SOLO JSON válido.
- TODOS los mensajes informativos y de error van a stderr (incluido el resumen
  final).
- Código de salida: 0 si se produjo JSON; 1 si no hay archivos de evidencia;
  2 si hay archivos pero ninguno se pudo procesar.

Regla de conteo de tokens (documentada y aplicada):
- Solo los eventos de ``events.rows`` con ``kind == "usage-tokens"`` y
  ``message`` JSON válido aportan telemetría. Eventos con otro ``kind`` se
  ignoran (se cuentan como omitidos); mensajes no-JSON se cuentan como
  malformados, sin crash.
- El consumo CONOCIDO se toma exclusivamente de las claves anidadas
  ``usage.*`` (``input``, ``output``, ``reasoning``, ``cache.read``,
  ``cache.write``, ``costUsd``). Las claves top-level equivalentes
  (``cacheReadTokens``, ``cacheWriteTokens``, ``reasoningTokens``,
  ``costUsd``, ``messagesCounted``...) se ignoran como fuente primaria para
  evitar doble conteo y solo se usan como fallback cuando la clave anidada
  correspondiente NO existe en ``usage``.
- Un evento con ``usage: null`` o ``usageKnown: false`` es consumo
  DESCONOCIDO: se cuenta como evento desconocido y su ``budgetTokens`` se
  acumula como presupuesto en riesgo. Nunca se reporta como consumo 0.
- Las reservas (``reservations.rows``) describen el mismo consumo que los
  eventos usage-tokens cuando están en estado ``settled``: su
  ``consumption_json`` se agrega por separado y NO se suma a usage-tokens
  (reconciliación, no adición). Las claves auténticas de ``consumption_json``
  son ``inputTokens``, ``outputTokens``, ``cacheReadTokens`` y
  ``cacheCreationTokens`` (mapeadas a ``input``, ``output``, ``cacheRead`` y
  ``cacheWrite`` en el agregado). ``consumptionKnown`` solo pasa a True si la
  fila settled aporta al menos UNA clave numérica reconocida; si no (dict
  vacío, claves desconocidas, valores no numéricos o JSON inválido) la fila se
  contabiliza en ``consumptionUnknown`` y NUNCA se reporta consumo 0 como
  conocido. ``settled_unknown`` y ``open`` cuentan como presupuesto en riesgo
  (``max_tokens``), nunca como consumo. ``released`` se libera y no supone
  riesgo.
- La telemetría auténtica de llamadas a herramientas (``toolTelemetry``, forma
  ``OpenCodeToolTelemetry`` de control-center/src/api/orchestration.ts) se
  agrega en la sección EXPLÍCITA ``toolCalls.telemetry`` (``events``,
  ``eventsWithTelemetry``, ``eventsWithoutTelemetry``, ``statuses``,
  ``totalCalls``, ``duplicates``, ``calls``, ``uniqueCount``, ``repeatCount``,
  ``fingerprints``, ``missingTelemetry``, ``unknown``) sin mezclarla con
  ``byAgent``/``byTool``/``repeatedToolCalls``. Claves numéricas ajenas a esa
  forma (p. ej. un ``totalCalls`` top-level del mensaje) se ignoran; no se
  inventan huellas ni claves.
- La duración (``durationSeconds``) es None si alguna marca temporal no es
  parseable o si ambas lo son pero no son comparables (una naive y otra aware,
  zonas horarias mezcladas): se declara desconocida en lugar de lanzar
  excepción. Con marcas comparables (aware/aware o naive/naive) el cálculo es
  exacto.
- NO se fabrican huellas (fingerprints) de grep u otras herramientas: si la
  evidencia no contiene telemetría auténtica de argumentos, se reporta
  ``grepFingerprints: "unavailable"`` en lugar de inventar datos.
"""
import argparse
import json
import os
import sys
from datetime import datetime

DEFAULT_RUNS_DIR = os.path.expanduser("~/.local/state/factory-integration-backups")
SCHEMA_VERSION = 2


def _stderr(msg):
    print(f"[extract-metrics] {msg}", file=sys.stderr)


def _num(value):
    """Devuelve el valor si es numérico real (no bool); si no, None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    return None


def _parse_iso(value):
    """Parsea una fecha ISO-8601 (con 'Z' o desplazamiento); None si es inválida."""
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _duration_seconds(started_at, finished_at):
    """Duración exacta en segundos (redondeo a milisegundos) o None.

    Devuelve None si alguna marca no es parseable o si ambas lo son pero no
    son comparables (una naive y otra aware, zonas horarias mezcladas): la
    duración se declara desconocida en lugar de lanzar TypeError.
    """
    started = _parse_iso(started_at)
    finished = _parse_iso(finished_at)
    if started is None or finished is None:
        return None
    try:
        return round((finished - started).total_seconds(), 3)
    except TypeError:
        return None


def find_evidence_files(base_dir):
    """Lista determinista de archivos de evidencia: ``*.json`` con ``evidence``
    en el nombre, deduplicados por ruta real (symlinks incluidos) y ordenados.
    """
    found = []
    if not os.path.isdir(base_dir):
        return found
    seen = set()
    for root, dirs, files in os.walk(base_dir):
        dirs.sort()
        for name in sorted(files):
            lowered = name.lower()
            if not lowered.endswith(".json") or "evidence" not in lowered:
                continue
            path = os.path.join(root, name)
            real = os.path.realpath(path)
            if real in seen:
                continue
            seen.add(real)
            found.append(path)
    return sorted(found)


# ---------------------------------------------------------------------------
# Tokens y tool calls desde eventos usage-tokens
# ---------------------------------------------------------------------------

def _new_usage_totals():
    return {
        "known": {
            "events": 0, "input": 0, "output": 0, "reasoning": 0,
            "cacheRead": 0, "cacheWrite": 0,
        },
        "unknown": {"events": 0, "atRiskBudgetTokens": 0},
        "costUsd": 0.0,
        "byEngine": {},
    }


def _engine_bucket(by_engine, engine):
    return by_engine.setdefault(engine or "unknown", {
        "events": 0, "input": 0, "output": 0, "reasoning": 0,
        "cacheRead": 0, "cacheWrite": 0, "costUsd": 0.0,
    })


def _add_usage_event(totals, msg):
    """Clasifica un mensaje usage-tokens como conocido o desconocido y agrega."""
    engine = msg.get("engine") if isinstance(msg.get("engine"), str) else None
    usage = msg.get("usage")
    usage_known = msg.get("usageKnown")

    if not isinstance(usage, dict) or usage_known is False:
        # Consumo desconocido: nunca se cuenta como 0.
        budget = _num(msg.get("budgetTokens"))
        totals["unknown"]["events"] += 1
        if budget is not None:
            totals["unknown"]["atRiskBudgetTokens"] += budget
        return

    totals["known"]["events"] += 1
    eng = _engine_bucket(totals["byEngine"], engine)
    eng["events"] += 1

    for bucket, nested, top_level in (
        ("input", "input", None),
        ("output", "output", None),
        ("reasoning", "reasoning", "reasoningTokens"),
    ):
        value = _num(usage.get(nested))
        if value is None and top_level:
            value = _num(msg.get(top_level))
        if value is not None:
            totals["known"][bucket] += value
            eng[bucket] += value

    cache = usage.get("cache")
    cache_read = _num(cache.get("read")) if isinstance(cache, dict) else None
    cache_write = _num(cache.get("write")) if isinstance(cache, dict) else None
    if cache_read is None:
        cache_read = _num(msg.get("cacheReadTokens"))
    if cache_write is None:
        cache_write = _num(msg.get("cacheWriteTokens"))
    if cache_write is None:
        cache_write = _num(msg.get("cacheCreationTokens"))
    if cache_read is not None:
        totals["known"]["cacheRead"] += cache_read
        eng["cacheRead"] += cache_read
    if cache_write is not None:
        totals["known"]["cacheWrite"] += cache_write
        eng["cacheWrite"] += cache_write

    cost = _num(usage.get("costUsd"))
    if cost is None:
        cost = _num(msg.get("costUsd"))
    if cost is not None:
        totals["costUsd"] += cost
        eng["costUsd"] += cost


TELEMETRY_STATUSES = ("empty", "complete", "partial")


def _add_tool_calls(tool_totals, agent, msg):
    """Agrega toolCalls por agente y por herramienta, sin fabricar datos.

    ``toolTelemetry`` (forma auténtica ``OpenCodeToolTelemetry``) se agrega en
    la sección EXPLÍCITA ``toolCalls.telemetry``, sin mezclarla con
    ``byAgent``/``byTool``/``repeatedToolCalls`` del contrato existente.
    Cualquier clave numérica ajena (dentro o fuera de ``toolTelemetry``, p. ej.
    un ``totalCalls`` top-level del mensaje) se ignora; no se inventan huellas
    ni claves.
    """
    telemetry_section = tool_totals["telemetry"]
    telemetry_section["events"] += 1

    calls = msg.get("toolCalls")
    if isinstance(calls, dict):
        per_agent = tool_totals["byAgent"].setdefault(agent or "unknown", {})
        for tool, count in calls.items():
            value = _num(count)
            if value is None:
                continue
            per_agent[tool] = per_agent.get(tool, 0) + value
            tool_totals["byTool"][tool] = tool_totals["byTool"].get(tool, 0) + value

    repeated = _num(msg.get("repeatedToolCalls"))
    if repeated is not None:
        tool_totals["repeatedToolCalls"] += repeated

    telemetry = msg.get("toolTelemetry")
    if not isinstance(telemetry, dict) or not telemetry:
        telemetry_section["eventsWithoutTelemetry"] += 1
        return
    telemetry_section["eventsWithTelemetry"] += 1

    status = telemetry.get("telemetryStatus")
    if isinstance(status, str) and status in TELEMETRY_STATUSES:
        telemetry_section["statuses"][status] = (
            telemetry_section["statuses"].get(status, 0) + 1)
    else:
        # telemetryStatus ausente o inválido: desconocido, sin inventar valor.
        telemetry_section["statuses"]["unknown"] = (
            telemetry_section["statuses"].get("unknown", 0) + 1)

    for field in ("totalCalls", "duplicates"):
        value = _num(telemetry.get(field))
        if value is not None:
            telemetry_section[field] += value

    for source, target in (
        ("calls", "calls"),
        ("unique_count", "uniqueCount"),
        ("repeat_count", "repeatCount"),
    ):
        mapping = telemetry.get(source)
        if not isinstance(mapping, dict):
            continue
        for tool, count in mapping.items():
            value = _num(count)
            if value is None:
                continue
            telemetry_section[target][tool] = (
                telemetry_section[target].get(tool, 0) + value)

    fingerprints = telemetry.get("fingerprints")
    if isinstance(fingerprints, dict):
        for key, values in fingerprints.items():
            if not isinstance(values, (list, tuple)):
                continue
            observed = telemetry_section["fingerprints"].setdefault(key, [])
            for value in values:
                # Solo huellas auténticas (string no vacío); sin duplicados y
                # sin fabricar ninguna.
                if isinstance(value, str) and value and value not in observed:
                    observed.append(value)

    missing = telemetry.get("missing_telemetry")
    if isinstance(missing, dict):
        for key, value in missing.items():
            if value is True:
                telemetry_section["missingTelemetry"][key] = True

    unknown = telemetry.get("unknown")
    if isinstance(unknown, dict):
        for counter in ("withoutIdentity", "withoutArgument",
                        "withoutResult", "withoutFingerprint"):
            value = _num(unknown.get(counter))
            if value is not None:
                telemetry_section["unknown"] += value


def process_events(data):
    """Procesa events.rows: usage-tokens válidos, malformados y otros kinds."""
    events = data.get("events") if isinstance(data.get("events"), dict) else {}
    rows = events.get("rows") if isinstance(events.get("rows"), list) else []

    usage_totals = _new_usage_totals()
    tool_totals = {
        "byAgent": {}, "byTool": {}, "repeatedToolCalls": 0,
        "telemetry": {
            "events": 0, "eventsWithTelemetry": 0, "eventsWithoutTelemetry": 0,
            "statuses": {}, "totalCalls": 0, "duplicates": 0,
            "calls": {}, "uniqueCount": {}, "repeatCount": {},
            "fingerprints": {}, "missingTelemetry": {}, "unknown": 0,
        },
    }
    stats = {
        "eventsTotal": len(rows),
        "usageTokensEvents": 0,
        "malformedUsageMessages": 0,
        "skippedOtherKinds": 0,
    }

    for event in rows:
        if not isinstance(event, dict) or event.get("kind") != "usage-tokens":
            stats["skippedOtherKinds"] += 1
            continue
        stats["usageTokensEvents"] += 1
        raw = event.get("message")
        msg = None
        if isinstance(raw, str):
            try:
                parsed = json.loads(raw)
            except (json.JSONDecodeError, ValueError):
                parsed = None
            if isinstance(parsed, dict):
                msg = parsed
        if msg is None:
            stats["malformedUsageMessages"] += 1
            continue

        agent = msg.get("agent") if isinstance(msg.get("agent"), str) else "unknown"
        _add_usage_event(usage_totals, msg)
        _add_tool_calls(tool_totals, agent, msg)

    return usage_totals, tool_totals, stats


# ---------------------------------------------------------------------------
# Reservas, agentes y fila de ronda
# ---------------------------------------------------------------------------

# Claves auténticas de consumption_json -> bucket del agregado.
RESERVATION_CONSUMPTION_KEYS = (
    ("inputTokens", "input"),
    ("outputTokens", "output"),
    ("cacheReadTokens", "cacheRead"),
    ("cacheCreationTokens", "cacheWrite"),
)


def _extract_reservations(data):
    """Agrega reservations.rows por estado, sin sumarlas a usage-tokens.

    consumption_json usa las claves auténticas (inputTokens, outputTokens,
    cacheReadTokens, cacheCreationTokens), mapeadas a input, output, cacheRead
    y cacheWrite. consumptionKnown solo pasa a True si una fila settled aporta
    al menos una clave numérica reconocida; si no, la fila se contabiliza en
    consumptionUnknown y NUNCA se reporta consumo 0 como conocido.
    """
    container = data.get("reservations") if isinstance(data.get("reservations"), dict) else {}
    rows = container.get("rows") if isinstance(container.get("rows"), list) else []

    by_state = {}
    at_risk = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        state = row.get("state") or "unknown"
        entry = by_state.setdefault(state, {
            "count": 0, "maxTokens": 0,
            "consumption": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
            "consumptionKnown": False,
            "consumptionUnknown": 0,
        })
        entry["count"] += 1
        max_tokens = _num(row.get("max_tokens"))
        if max_tokens is not None:
            entry["maxTokens"] += max_tokens

        consumption = row.get("consumption_json")
        if isinstance(consumption, str):
            try:
                consumption = json.loads(consumption)
            except (json.JSONDecodeError, ValueError):
                consumption = None
        if state == "settled" and isinstance(consumption, dict):
            recognized = False
            for source, target in RESERVATION_CONSUMPTION_KEYS:
                value = _num(consumption.get(source))
                if value is not None:
                    entry["consumption"][target] += value
                    recognized = True
            if recognized:
                entry["consumptionKnown"] = True
            else:
                # Dict vacío, claves desconocidas o valores no numéricos
                # (bool/string no cuentan): consumo desconocido.
                entry["consumptionUnknown"] += 1
        elif state == "settled":
            # consumption_json ausente, no-dict o JSON inválido: desconocido,
            # nunca consumo 0 "conocido".
            entry["consumptionUnknown"] += 1

        if state in ("settled_unknown", "open") and max_tokens is not None:
            at_risk += max_tokens

    note = (
        "Las reservas settled describen el mismo consumo que los eventos "
        "usage-tokens (reconciliación): su consumption_json se agrega aquí y NO "
        "se suma a usage-tokens. settled_unknown y open cuentan como "
        "presupuesto en riesgo (max_tokens), nunca como consumo."
    )
    return {
        "totalReservations": len(rows),
        "byState": by_state,
        "atRiskMaxTokens": at_risk,
        "note": note,
    }


def _extract_agents(data):
    """Detalle de agentes desde agents.rows (no desde run.rows)."""
    container = data.get("agents") if isinstance(data.get("agents"), dict) else {}
    rows = container.get("rows") if isinstance(container.get("rows"), list) else []
    details = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        detail = {
            "agentId": row.get("agent_id"),
            "engine": row.get("engine"),
            "modelId": row.get("model_id"),
            "status": row.get("status"),
        }
        duration = _duration_seconds(row.get("started_at"), row.get("finished_at"))
        if duration is not None:
            detail["durationSeconds"] = duration
        details.append(detail)
    return details, len(details)


def load_evidence(path):
    """Carga y parsea un archivo de evidencia; None (con mensaje en stderr) si falla."""
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        _stderr(f"ERROR leyendo {path}: {exc}")
        return None
    if not isinstance(data, dict):
        _stderr(f"ERROR: {path} no contiene un objeto JSON de evidencia")
        return None
    return data


def is_round_evidence(data):
    """True solo si el archivo tiene forma de evidencia de ronda (``run.rows``
    no vacío o ``runId``). Los archivos auxiliares (p. ej. build-evidence.json)
    se descartan como rondas sin tratarlos como error.
    """
    if not isinstance(data, dict):
        return False
    run_rows = data.get("run", {}).get("rows") if isinstance(data.get("run"), dict) else None
    if isinstance(run_rows, list) and run_rows:
        return True
    return isinstance(data.get("runId"), str) and bool(data.get("runId"))


def build_report(path, data):
    """Construye el reporte completo de una ronda a partir de su evidencia."""
    run_container = data.get("run") if isinstance(data.get("run"), dict) else {}
    run_rows = run_container.get("rows") if isinstance(run_container.get("rows"), list) else []
    run_row = run_rows[0] if run_rows and isinstance(run_rows[0], dict) else {}

    run_id = run_row.get("id") or data.get("runId") or ""
    thread_id = run_row.get("thread_id") or data.get("threadId") or ""

    usage_totals, tool_totals, stats = process_events(data)
    reservations = _extract_reservations(data)
    agents, agents_count = _extract_agents(data)
    duration = _duration_seconds(run_row.get("started_at"), run_row.get("finished_at"))

    return {
        "file": path,
        "basename": os.path.basename(path),
        "runId": run_id,
        "threadId": thread_id,
        "roundNumber": run_row.get("round_number"),
        "status": run_row.get("status"),
        "projectPath": run_row.get("project_path"),
        "durationSeconds": duration,
        "agentsCount": agents_count,
        "agents": agents,
        "usageTokensCount": stats["usageTokensEvents"],
        "usageTokens": usage_totals,
        "toolCalls": tool_totals,
        "reservations": reservations,
        "events": stats,
        "grepFingerprints": "unavailable",
    }


def process_evidence_file(path):
    """Compatibilidad: carga, valida y construye el reporte; None si no aplica."""
    data = load_evidence(path)
    if data is None or not is_round_evidence(data):
        return None
    return build_report(path, data)


def _compact_run_summary(report):
    """Entrada compacta de summary.runs, indexada por runId (nunca basename)."""
    return {
        "file": report["file"],
        "basename": report["basename"],
        "runId": report["runId"],
        "threadId": report["threadId"],
        "roundNumber": report["roundNumber"],
        "status": report["status"],
        "durationSeconds": report["durationSeconds"],
        "agentsCount": report["agentsCount"],
        "usageTokensCount": report["usageTokensCount"],
        "usageTokens": report["usageTokens"],
        "toolCalls": report["toolCalls"],
        "reservations": report["reservations"],
        "events": report["events"],
        "grepFingerprints": report["grepFingerprints"],
    }


def build_output(base_dir, reports, failed, skipped=()):
    """Construye el documento de salida final."""
    runs = {}
    for index, report in enumerate(reports):
        key = report["runId"] or f"unknown:{report['basename']}"
        if key in runs:
            key = f"{key}#{index}"
        runs[key] = _compact_run_summary(report)

    return {
        "schemaVersion": SCHEMA_VERSION,
        "summary": {
            "source": "scripts/extract-metrics.py",
            "runsDir": base_dir,
            "files_processed": len(reports),
            "files_failed": len(failed),
            "files_skipped_not_round": len(skipped),
            "runs": runs,
        },
        "reports": reports,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Extractor de métricas desde evidencias persistentes de la fábrica",
    )
    parser.add_argument(
        "--runs", default=DEFAULT_RUNS_DIR,
        help=(
            "Directorio base con las evidencias "
            "(default: ~/.local/state/factory-integration-backups)"
        ),
    )
    parser.add_argument(
        "--output", "-o", default=None,
        help="Archivo de salida JSON (default: stdout, solo JSON)",
    )
    args = parser.parse_args(argv)

    base = os.path.abspath(os.path.expanduser(args.runs))
    files = find_evidence_files(base)
    if not files:
        _stderr(f"No se encontraron archivos de evidencia en {base}")
        return 1

    reports = []
    failed = []
    skipped = []
    for path in files:
        data = load_evidence(path)
        if data is None:
            failed.append(path)
            continue
        if not is_round_evidence(data):
            _stderr(f"Omitido (no es evidencia de ronda): {path}")
            skipped.append(path)
            continue
        reports.append(build_report(path, data))

    if not reports:
        _stderr(f"Ninguno de los {len(files)} archivo(s) de evidencia contenía una ronda")
        return 2

    output = build_output(base, reports, failed, skipped)
    payload = json.dumps(output, ensure_ascii=False, indent=2) + "\n"

    if args.output:
        with open(os.path.expanduser(args.output), "w", encoding="utf-8") as fh:
            fh.write(payload)
    else:
        sys.stdout.write(payload)

    _stderr(
        f"Procesados {len(reports)} archivo(s) desde {base} "
        f"(fallidos: {len(failed)}, omitidos por no ser de ronda: {len(skipped)}); "
        f"rondas: {list(output['summary']['runs'].keys())}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
