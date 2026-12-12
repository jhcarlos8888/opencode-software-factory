#!/usr/bin/env python3
"""Sondeo REAL de la segunda ruta de inferencia (LM Studio local).

Misión V §3: verifica con evidencia, sin habilitar nada:
identidad del modelo servido, streaming, llamadas a herramientas, modo JSON
y presencia/ausencia honesta de telemetría de uso. Solo lectura: jamás
arranca el servidor, jamás modifica el registro FAMR y jamás reintenta una
solicitud con resultado desconocido (cada POST se envía una sola vez; un
timeout se reporta como «resultado desconocido» y exige revisión manual).

La delegación FAMR/contingencia/cancelación exigen habilitación humana del
proveedor (canal `models.py`); este sondeo solo reporta ese prerrequisito.

Uso:
  python3 scripts/lmstudio-probe.py [--base-url http://127.0.0.1:1234/v1]
      [--model lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround]
      [--state-dir DIR] [--timeout 60]
Salida: JSON por stdout. rc=0 servidor alcanzable e identidad coincidente;
rc=2 servidor inalcanzable o identidad no coincidente; rc=3 sondeo parcial
con resultado desconocido en alguna solicitud.
"""
import argparse, json, sqlite3, sys, time, urllib.error, urllib.request

EXPECTED_HUMAN_ACTION = (
    "Acción del operador: abre LM Studio, carga el modelo indicado y pulsa "
    "'Start Server' (puerto 1234). Este sondeo jamás lo arranca por ti."
)

def http_json(url, payload=None, timeout=30):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read().decode("utf-8", "replace")

def probe(base, model_exact, state_dir, timeout):
    report = {"baseUrl": base, "model": model_exact, "checks": {}, "unknown": []}
    local_id = model_exact.split("/", 1)[1] if "/" in model_exact else model_exact
    # 1) Identidad
    try:
        status, body = http_json(base.rstrip("/") + "/models", timeout=min(timeout, 15))
        models = json.loads(body).get("data", [])
        ids = [m.get("id") for m in models if isinstance(m, dict)]
        report["checks"]["identity"] = {"httpStatus": status, "servedIds": ids,
                                        "expectedPresent": local_id in ids}
        if local_id not in ids:
            report["verdict"] = "identidad-no-coincidente"
            report["humanAction"] = EXPECTED_HUMAN_ACTION
            return report, 2
    except Exception as e:
        report["checks"]["identity"] = {"error": f"{type(e).__name__}: {e}"}
        report["verdict"] = "servidor-inalcanzable"
        report["humanAction"] = EXPECTED_HUMAN_ACTION
        return report, 2
    msgs = [{"role": "user", "content": "Responde solo la palabra: ok"}]
    # 2) Streaming (+ uso si el servidor lo reporta; jamás se inventa)
    t0 = time.time()
    try:
        req = urllib.request.Request(
            base.rstrip("/") + "/chat/completions",
            data=json.dumps({"model": local_id, "messages": msgs, "stream": True, "max_tokens": 16}).encode(),
            headers={"Content-Type": "application/json"})
        chunks, usage = 0, None
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            for raw in resp:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if payload == "[DONE]":
                    break
                chunks += 1
                try:
                    obj = json.loads(payload)
                    if isinstance(obj.get("usage"), dict):
                        usage = obj["usage"]
                except Exception:
                    pass
        report["checks"]["stream"] = {"chunks": chunks, "durationMs": round((time.time() - t0) * 1000),
                                      "usage": usage if usage is not None else "no-proporcionado"}
    except Exception as e:
        report["checks"]["stream"] = {"error": f"{type(e).__name__}: {e}"}
        report["unknown"].append("stream: resultado desconocido; no reintentar sin revisión manual")
    # 3) Herramientas (definición inofensiva, sin efectos)
    tool = {"type": "function", "function": {"name": "probe_ping", "description": "Sonda sin efectos",
            "parameters": {"type": "object", "properties": {"x": {"type": "string"}}, "required": ["x"]}}}
    try:
        _, body = http_json(base.rstrip("/") + "/chat/completions",
                            {"model": local_id, "messages": [{"role": "user", "content": "Llama a probe_ping con x='hola'."}],
                             "tools": [tool], "tool_choice": "required", "max_tokens": 128}, timeout=timeout)
        choice = (json.loads(body).get("choices") or [{}])[0]
        calls = ((choice.get("message") or {}).get("tool_calls")) or []
        report["checks"]["tools"] = {"toolCalls": len(calls),
                                     "names": [c.get("function", {}).get("name") for c in calls if isinstance(c, dict)]}
    except Exception as e:
        report["checks"]["tools"] = {"error": f"{type(e).__name__}: {e}"}
        report["unknown"].append("tools: resultado desconocido; no reintentar sin revisión manual")
    # 4) Modo JSON
    try:
        _, body = http_json(base.rstrip("/") + "/chat/completions",
                            {"model": local_id, "messages": [{"role": "user", "content": "Devuelve un objeto JSON con clave ok=true."}],
                             "response_format": {"type": "json_object"}, "max_tokens": 64}, timeout=timeout)
        content = (((json.loads(body).get("choices") or [{}])[0].get("message") or {}).get("content") or "")
        parsed = None
        try:
            parsed = json.loads(content)
        except Exception:
            pass
        report["checks"]["jsonMode"] = {"parsed": isinstance(parsed, dict), "contentRepr": content[:120]}
    except Exception as e:
        report["checks"]["jsonMode"] = {"error": f"{type(e).__name__}: {e}"}
        report["unknown"].append("jsonMode: resultado desconocido; no reintentar sin revisión manual")
    # 5) Prerrequisito FAMR (solo lectura del registro)
    if state_dir:
        try:
            db = state_dir.rstrip("/") + "/control-center/control-center.sqlite"
            conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            prov = conn.execute("SELECT enabled FROM router_providers WHERE provider_id='lmstudio'").fetchone()
            mod = conn.execute("SELECT status FROM router_models WHERE exact_id=?", (model_exact,)).fetchone()
            conn.close()
            report["checks"]["famrRegistry"] = {
                "providerEnabled": bool(prov[0]) if prov else None,
                "modelStatus": mod[0] if mod else None,
                "delegationReady": bool(prov and prov[0] and mod and mod[0] == "active"),
                "note": "La delegación FAMR exige habilitación humana; este sondeo no habilita nada."}
        except Exception as e:
            report["checks"]["famrRegistry"] = {"error": f"{type(e).__name__}: {e}"}
    report["verdict"] = "sondeo-parcial" if report["unknown"] else "servidor-ok"
    return report, (3 if report["unknown"] else 0)

def main():
    ap = argparse.ArgumentParser(description="Sondeo real de LM Studio local (solo lectura, sin reintentos).")
    ap.add_argument("--base-url", default="http://127.0.0.1:1234/v1")
    ap.add_argument("--model", default="lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround")
    ap.add_argument("--state-dir", default="")
    ap.add_argument("--timeout", type=int, default=60)
    args = ap.parse_args()
    report, rc = probe(args.base_url, args.model, args.state_dir, args.timeout)
    print(json.dumps(report, ensure_ascii=False, indent=1))
    return rc

if __name__ == "__main__":
    sys.exit(main())
