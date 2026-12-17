#!/usr/bin/env python3
"""Tests de scripts/extract-metrics.py (unittest, sin dependencias externas).

Ejecución:
    python3 scripts/extract-metrics.test.py

Cubre: claves únicas por runId (aunque el basename coincida), identidad de
ronda (run_id/thread_id), conteo de agentes desde agents.rows, duración exacta
y None con zonas horarias mezcladas, separación de tokens conocido/desconocido/
caché/reasoning/cost, reservas con claves auténticas de consumption_json sin
doble conteo (consumptionKnown solo con claves numéricas reconocidas;
consumptionUnknown en caso contrario), sección explícita toolCalls.telemetry
(OpenCodeToolTelemetry) sin mezclarla con byAgent/byTool/repeatedToolCalls,
fallback cacheCreationTokens, manejo seguro de usage null / mensajes
malformados, ausencia de huellas fabricadas, stdout JSON puro, mensajes
informativos en stderr y, si el directorio real existe, validación de solo
lectura contra las 4 rondas persistentes.
"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "extract-metrics.py")

import importlib.util

_spec = importlib.util.spec_from_file_location("extract_metrics", SCRIPT)
extract_metrics = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(extract_metrics)

DEFAULT_RUNS_DIR = os.path.expanduser("~/.local/state/factory-integration-backups")

STARTED = "2026-01-01T10:00:00.000Z"
FINISHED = "2026-01-01T10:00:12.500Z"
DURATION = 12.5


def _evidence_doc(run_id, thread_id):
    """Evidencia sintética con la estructura auténtica de las rondas."""
    return {
        "runId": run_id,
        "threadId": thread_id,
        "run": {
            "rows": [{
                "id": run_id,
                "thread_id": thread_id,
                "round_number": 1,
                "status": "completed",
                "project_path": "/tmp/project",
                "started_at": STARTED,
                "finished_at": FINISHED,
                "instructions": "instrucciones de prueba",
                "summary_json": None,
                "configuration_snapshot_json": None,
                "continuity_context": None,
                "updated_at": FINISHED,
            }],
        },
        "agents": {
            "rows": [
                {"agent_id": "impl", "engine": "opencode", "model_id": "m1",
                 "status": "done", "started_at": STARTED,
                 "finished_at": "2026-01-01T10:00:10.000Z"},
                {"agent_id": "tester", "engine": "claude", "model_id": "m2",
                 "status": "done"},
                {"agent_id": "reviewer", "engine": "opencode", "model_id": "m3",
                 "status": "done"},
            ],
        },
        "events": {
            "rows": [
                {"kind": "usage-tokens", "message": json.dumps({
                    "agent": "impl", "engine": "opencode", "mode": "build",
                    "budgetTokens": 100000,
                    "usage": {"input": 100, "output": 50, "reasoning": 10,
                              "cache": {"read": 200, "write": 20},
                              "costUsd": 0.05},
                    "usageKnown": True,
                    "cacheReadTokens": 9999, "cacheWriteTokens": 8888,
                    "reasoningTokens": 7777, "costUsd": 9.99,
                    "messagesCounted": 42,
                    "toolCalls": {"read": 3, "grep": 2},
                    "repeatedToolCalls": 1,
                })},
                {"kind": "usage-tokens", "message": json.dumps({
                    "agent": "tester", "engine": "claude", "usage": None,
                    "usageKnown": False, "budgetTokens": 4000,
                    "toolCalls": {"grep": 1},
                })},
                {"kind": "usage-tokens", "message": "no-es-json{{"},
                {"kind": "log", "message": "texto plano sin JSON"},
            ],
        },
        "reservations": {
            "rows": [
                {"agent_id": "impl", "thread_id": thread_id,
                 "decision_id": "d1", "state": "settled", "max_tokens": 1000,
                 "consumption_json": json.dumps(
                     {"inputTokens": 120, "outputTokens": 30,
                      "cacheReadTokens": 5, "cacheCreationTokens": 2})},
                {"agent_id": "impl", "thread_id": thread_id,
                 "decision_id": "d2", "state": "settled_unknown",
                 "max_tokens": 800, "consumption_json": None},
                {"agent_id": "tester", "thread_id": thread_id,
                 "decision_id": "d3", "state": "open", "max_tokens": 300,
                 "consumption_json": None},
                {"agent_id": "tester", "thread_id": thread_id,
                 "decision_id": "d4", "state": "released", "max_tokens": 100,
                 "consumption_json": None},
            ],
        },
    }


class ExtractMetricsTestCase(unittest.TestCase):
    """Tests sobre fixtures temporales (dos rondas con el mismo basename)."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.runs_dir = os.path.join(tmp.name, "runs")
        for subdir, run_id, thread_id in (
            ("alpha", "run-alpha", "thread-alpha"),
            ("beta", "run-beta", "thread-beta"),
        ):
            target = os.path.join(self.runs_dir, subdir)
            os.makedirs(target)
            with open(os.path.join(target, "evidence.json"), "w",
                      encoding="utf-8") as fh:
                json.dump(_evidence_doc(run_id, thread_id), fh)

    def _run_main(self, extra_args=None):
        """Ejecuta main() en proceso capturando stdout/stderr; devuelve (rc, out, err, doc)."""
        stdout, stderr = io.StringIO(), io.StringIO()
        argv = ["--runs", self.runs_dir] + (extra_args or [])
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = extract_metrics.main(argv)
        out = stdout.getvalue()
        err = stderr.getvalue()
        doc = json.loads(out) if out.strip() else None
        return rc, out, err, doc

    # -- identidad de ronda ------------------------------------------------

    def test_same_basename_yields_two_run_keys(self):
        rc, _, _, doc = self._run_main()
        self.assertEqual(rc, 0)
        self.assertEqual(doc["summary"]["files_processed"], 2)
        self.assertEqual(sorted(doc["summary"]["runs"].keys()),
                         ["run-alpha", "run-beta"])

    def test_run_identity_is_real(self):
        _, _, _, doc = self._run_main()
        for run_id, thread_id in (("run-alpha", "thread-alpha"),
                                  ("run-beta", "thread-beta")):
            entry = doc["summary"]["runs"][run_id]
            self.assertEqual(entry["runId"], run_id)
            self.assertEqual(entry["threadId"], thread_id)
            report = next(r for r in doc["reports"] if r["runId"] == run_id)
            self.assertEqual(report["runId"], run_id)
            self.assertEqual(report["threadId"], thread_id)
            self.assertEqual(report["status"], "completed")

    def test_agents_counted_from_agents_rows(self):
        _, _, _, doc = self._run_main()
        for entry in doc["summary"]["runs"].values():
            self.assertEqual(entry["agentsCount"], 3)
        report = doc["reports"][0]
        self.assertEqual(report["agentsCount"], len(report["agents"]))
        impl = next(a for a in report["agents"] if a["agentId"] == "impl")
        self.assertEqual(impl["engine"], "opencode")
        self.assertEqual(impl["modelId"], "m1")
        self.assertEqual(impl["status"], "done")
        self.assertAlmostEqual(impl["durationSeconds"], 10.0, places=3)

    def test_duration_is_exact(self):
        _, _, _, doc = self._run_main()
        for entry in doc["summary"]["runs"].values():
            self.assertAlmostEqual(entry["durationSeconds"], DURATION, delta=0.002)
            self.assertEqual(entry["durationSeconds"], round(DURATION, 3))

    # -- tokens ------------------------------------------------------------

    def test_usage_known_unknown_split(self):
        _, _, _, doc = self._run_main()
        for entry in doc["summary"]["runs"].values():
            tokens = entry["usageTokens"]
            known = tokens["known"]
            unknown = tokens["unknown"]
            # Solo 1 evento conocido y 1 desconocido (1 malformado aparte).
            self.assertEqual(known["events"], 1)
            self.assertEqual(unknown["events"], 1)
            # Consumo conocido viene solo de usage.* anidado.
            self.assertEqual(known["input"], 100)
            self.assertEqual(known["output"], 50)
            self.assertEqual(known["reasoning"], 10)
            # Caché separada; sin doble conteo con top-level (9999/8888 ignorados).
            self.assertEqual(known["cacheRead"], 200)
            self.assertEqual(known["cacheWrite"], 20)
            # Costo desde usage.costUsd, no desde top-level 9.99.
            self.assertAlmostEqual(tokens["costUsd"], 0.05, places=6)
            # usage null/usageKnown false ⇒ presupuesto en riesgo, no consumo 0.
            self.assertEqual(unknown["atRiskBudgetTokens"], 4000)
            self.assertEqual(known["input"] + known["output"], 150)
            # Desglose por motor.
            self.assertEqual(tokens["byEngine"]["opencode"]["input"], 100)

    def test_usage_null_not_counted_as_zero(self):
        """El evento desconocido no debe aportar 0 al consumo conocido."""
        _, _, _, doc = self._run_main()
        entry = doc["summary"]["runs"]["run-alpha"]
        self.assertEqual(entry["usageTokens"]["known"]["input"], 100)
        self.assertEqual(entry["usageTokens"]["unknown"]["events"], 1)
        self.assertEqual(entry["usageTokensCount"], 3)
        self.assertEqual(entry["events"]["malformedUsageMessages"], 1)
        self.assertEqual(entry["events"]["skippedOtherKinds"], 1)
        self.assertEqual(entry["events"]["eventsTotal"], 4)

    # -- tool calls y huellas ----------------------------------------------

    def test_tool_calls_aggregated_and_no_fabricated_fingerprints(self):
        _, out, _, doc = self._run_main()
        entry = doc["summary"]["runs"]["run-alpha"]
        self.assertEqual(entry["toolCalls"]["byAgent"]["impl"],
                         {"read": 3, "grep": 2})
        self.assertEqual(entry["toolCalls"]["byAgent"]["tester"], {"grep": 1})
        self.assertEqual(entry["toolCalls"]["byTool"],
                         {"read": 3, "grep": 3})
        self.assertEqual(entry["toolCalls"]["repeatedToolCalls"], 1)
        # No se fabrican huellas: sin fp_hash ni fingerprints inventados.
        self.assertNotIn("fp_hash", out)
        self.assertEqual(entry["grepFingerprints"], "unavailable")
        for report in doc["reports"]:
            self.assertEqual(report["grepFingerprints"], "unavailable")

    # -- reservas -----------------------------------------------------------

    def test_reservations_split_and_no_double_count(self):
        _, _, _, doc = self._run_main()
        entry = doc["summary"]["runs"]["run-alpha"]
        by_state = entry["reservations"]["byState"]
        self.assertEqual(by_state["settled"]["count"], 1)
        self.assertEqual(by_state["settled"]["maxTokens"], 1000)
        self.assertTrue(by_state["settled"]["consumptionKnown"])
        # Claves auténticas mapeadas: inputTokens→input, outputTokens→output,
        # cacheReadTokens→cacheRead, cacheCreationTokens→cacheWrite.
        self.assertEqual(by_state["settled"]["consumption"],
                         {"input": 120, "output": 30, "cacheRead": 5, "cacheWrite": 2})
        self.assertEqual(by_state["settled"]["consumptionUnknown"], 0)
        self.assertEqual(by_state["settled_unknown"]["count"], 1)
        self.assertEqual(by_state["open"]["count"], 1)
        self.assertEqual(by_state["released"]["count"], 1)
        # Presupuesto en riesgo: settled_unknown + open (released no).
        self.assertEqual(entry["reservations"]["atRiskMaxTokens"], 1100)
        # El consumo settled NO se suma a usage-tokens (reconciliación).
        self.assertEqual(entry["usageTokens"]["known"]["input"], 100)
        self.assertEqual(entry["usageTokens"]["known"]["output"], 50)
        self.assertEqual(entry["usageTokens"]["known"]["cacheRead"], 200)

    # -- CLI: stdout JSON puro, stderr informativo, códigos de salida -------

    def test_stdout_is_pure_json_and_info_goes_to_stderr(self):
        proc = subprocess.run(
            [sys.executable, SCRIPT, "--runs", self.runs_dir],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0)
        doc = json.loads(proc.stdout)  # falla si stdout no es JSON puro
        self.assertEqual(len(doc["summary"]["runs"]), 2)
        self.assertIn("[extract-metrics]", proc.stderr)

    def test_output_file_receives_only_json(self):
        out_path = os.path.join(self.runs_dir, "..", "extracted.json")
        rc, stdout, _, _ = self._run_main(["--output", out_path])
        self.assertEqual(rc, 0)
        self.assertEqual(stdout, "")
        with open(out_path, encoding="utf-8") as fh:
            doc = json.load(fh)
        self.assertEqual(sorted(doc["summary"]["runs"].keys()),
                         ["run-alpha", "run-beta"])

    def test_exit_code_1_when_no_evidence_files(self):
        empty = tempfile.TemporaryDirectory()
        self.addCleanup(empty.cleanup)
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            rc = extract_metrics.main(["--runs", empty.name])
        self.assertEqual(rc, 1)
        self.assertEqual(stdout.getvalue(), "")
        self.assertIn("No se encontraron archivos", stderr.getvalue())

    def test_find_evidence_files_dedupes_and_is_deterministic(self):
        files = extract_metrics.find_evidence_files(self.runs_dir)
        self.assertEqual(len(files), len(set(os.path.realpath(f) for f in files)))
        self.assertEqual(files, sorted(files))
        self.assertEqual(len(files), 2)

    def test_auxiliary_non_round_files_are_skipped(self):
        """Un *.json con 'evidence' en el nombre sin forma de ronda se omite."""
        aux = os.path.join(self.runs_dir, "aux")
        os.makedirs(aux)
        with open(os.path.join(aux, "build-evidence.json"), "w",
                  encoding="utf-8") as fh:
            json.dump({"command": "make test", "exitCode": 0}, fh)
        rc, _, _, doc = self._run_main()
        self.assertEqual(rc, 0)
        self.assertEqual(doc["summary"]["files_processed"], 2)
        self.assertEqual(doc["summary"]["files_skipped_not_round"], 1)
        self.assertEqual(len(doc["reports"]), 2)


class AuthenticKeysTestCase(unittest.TestCase):
    """Tests unitarios sobre build_report para las formas auténticas.

    Cubre: claves auténticas de consumption_json y consumptionUnknown,
    sección explícita toolCalls.telemetry (OpenCodeToolTelemetry) sin mezclar
    con byAgent/byTool/repeatedToolCalls, fallback cacheCreationTokens y
    duración None con zonas horarias mezcladas.
    """

    def _report(self, events=(), reservations=(), run_rows=()):
        data = {
            "runId": "run-unit",
            "events": {"rows": list(events)},
            "reservations": {"rows": list(reservations)},
        }
        if run_rows:
            data["run"] = {"rows": list(run_rows)}
        return extract_metrics.build_report("unit.json", data)

    @staticmethod
    def _usage_event(msg_dict):
        return {"kind": "usage-tokens", "message": json.dumps(msg_dict)}

    # -- defecto 2: reservas con claves auténticas --------------------------

    def test_reservations_authentic_keys_mapped(self):
        report = self._report(reservations=[{
            "state": "settled", "max_tokens": 500,
            "consumption_json": json.dumps({
                "inputTokens": 10, "outputTokens": 20,
                "cacheReadTokens": 30, "cacheCreationTokens": 40,
            }),
        }])
        settled = report["reservations"]["byState"]["settled"]
        self.assertTrue(settled["consumptionKnown"])
        self.assertEqual(settled["consumptionUnknown"], 0)
        self.assertEqual(settled["consumption"],
                         {"input": 10, "output": 20, "cacheRead": 30, "cacheWrite": 40})

    def test_reservations_unknown_keys_are_not_known_zero(self):
        report = self._report(reservations=[{
            "state": "settled", "max_tokens": 500,
            "consumption_json": json.dumps(
                {"tokens": 5, "label": "x", "flag": True}),
        }])
        settled = report["reservations"]["byState"]["settled"]
        self.assertFalse(settled["consumptionKnown"])
        self.assertEqual(settled["consumption"],
                         {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0})
        self.assertEqual(settled["consumptionUnknown"], 1)

    def test_reservations_invalid_empty_and_non_numeric(self):
        # JSON inválido, dict vacío, valores bool/string y consumption_json
        # ausente: consumo desconocido, nunca 0 "conocido".
        report = self._report(reservations=[
            {"state": "settled", "max_tokens": 1, "consumption_json": "{no es json"},
            {"state": "settled", "max_tokens": 2, "consumption_json": "{}"},
            {"state": "settled", "max_tokens": 3,
             "consumption_json": json.dumps({"inputTokens": True})},
            {"state": "settled", "max_tokens": 4,
             "consumption_json": json.dumps({"outputTokens": "30"})},
            {"state": "settled", "max_tokens": 5, "consumption_json": None},
        ])
        settled = report["reservations"]["byState"]["settled"]
        self.assertEqual(settled["count"], 5)
        self.assertFalse(settled["consumptionKnown"])
        self.assertEqual(settled["consumptionUnknown"], 5)
        self.assertEqual(settled["maxTokens"], 15)

    def test_reservations_partial_recognition_marks_known(self):
        # Una sola clave numérica reconocida basta para consumptionKnown.
        report = self._report(reservations=[{
            "state": "settled", "max_tokens": 1,
            "consumption_json": json.dumps({"outputTokens": 7, "otra": "x"}),
        }])
        settled = report["reservations"]["byState"]["settled"]
        self.assertTrue(settled["consumptionKnown"])
        self.assertEqual(settled["consumption"]["output"], 7)
        self.assertEqual(settled["consumptionUnknown"], 0)

    # -- defecto 3: toolTelemetry auténtica en sección explícita ------------

    @staticmethod
    def _authentic_telemetry():
        return {
            "telemetryStatus": "partial",
            "totalCalls": 5,
            "duplicates": 1,
            "identities": {"impl": ["read", "grep"]},
            "calls": {"read": 2, "grep": 3},
            "unique_count": {"impl:read": 2},
            "repeat_count": {"impl:read": 1},
            "fingerprints": {"impl:read": [
                "aabbccdd11223344", "aabbccdd11223344", "ffeeddccbbaa9988"]},
            "progress": {"impl:read": True},
            "missing_telemetry": {"impl:read": True, "impl:grep": False},
            "unknown": {"withoutIdentity": 1, "withoutArgument": 0,
                        "withoutResult": 0, "withoutFingerprint": 0},
        }

    def test_telemetry_authentic_shape_aggregated(self):
        msg = {
            "agent": "impl", "usage": {"input": 1}, "usageKnown": True,
            "toolCalls": {"read": 3},
            "repeatedToolCalls": 1,
            "toolTelemetry": self._authentic_telemetry(),
        }
        report = self._report(events=[self._usage_event(msg)])
        tel = report["toolCalls"]["telemetry"]
        self.assertEqual(tel["events"], 1)
        self.assertEqual(tel["eventsWithTelemetry"], 1)
        self.assertEqual(tel["eventsWithoutTelemetry"], 0)
        self.assertEqual(tel["statuses"], {"partial": 1})
        self.assertEqual(tel["totalCalls"], 5)
        self.assertEqual(tel["duplicates"], 1)
        self.assertEqual(tel["calls"], {"read": 2, "grep": 3})
        self.assertEqual(tel["uniqueCount"], {"impl:read": 2})
        self.assertEqual(tel["repeatCount"], {"impl:read": 1})
        # Huellas únicas observadas, sin fabricar y sin duplicar.
        self.assertEqual(tel["fingerprints"],
                         {"impl:read": ["aabbccdd11223344", "ffeeddccbbaa9988"]})
        # missingTelemetry por key con OR booleano; False no fabrica clave.
        self.assertEqual(tel["missingTelemetry"], {"impl:read": True})
        self.assertEqual(tel["unknown"], 1)
        # El contrato toolCalls no cambia por la telemetría.
        self.assertEqual(report["toolCalls"]["byAgent"], {"impl": {"read": 3}})
        self.assertEqual(report["toolCalls"]["byTool"], {"read": 3})
        self.assertEqual(report["toolCalls"]["repeatedToolCalls"], 1)

    def test_telemetry_ignores_foreign_numeric_keys(self):
        # totalCalls/duplicates top-level del mensaje NO se cuentan; claves
        # numéricas ajenas dentro de toolTelemetry (forma plana vieja) tampoco.
        plain = {
            "agent": "tester", "usage": {"input": 1}, "usageKnown": True,
            "totalCalls": 99, "duplicates": 88,
        }
        flat = {
            "agent": "reviewer", "usage": {"input": 1}, "usageKnown": True,
            "toolTelemetry": {"read": 7},  # forma plana: no es auténtica
        }
        report = self._report(events=[self._usage_event(plain),
                                      self._usage_event(flat)])
        tel = report["toolCalls"]["telemetry"]
        self.assertEqual(tel["totalCalls"], 0)
        self.assertEqual(tel["duplicates"], 0)
        self.assertEqual(tel["calls"], {})
        self.assertEqual(tel["events"], 2)
        self.assertEqual(tel["eventsWithTelemetry"], 1)
        self.assertEqual(tel["eventsWithoutTelemetry"], 1)
        # La forma plana (sin telemetryStatus) es desconocida, sin inventar.
        self.assertEqual(tel["statuses"], {"unknown": 1})

    def test_telemetry_invalid_status_counts_unknown(self):
        msg = {
            "agent": "impl", "usage": {"input": 1}, "usageKnown": True,
            "toolTelemetry": {"telemetryStatus": 3, "totalCalls": 2},
        }
        report = self._report(events=[self._usage_event(msg)])
        tel = report["toolCalls"]["telemetry"]
        self.assertEqual(tel["statuses"], {"unknown": 1})
        # totalCalls auténtico dentro de toolTelemetry sí se agrega.
        self.assertEqual(tel["totalCalls"], 2)

    # -- defecto 4: fallback cacheCreationTokens ----------------------------

    def test_cache_write_fallback_cache_creation_tokens(self):
        msg = {
            "agent": "impl", "usage": {"input": 5}, "usageKnown": True,
            "cacheCreationTokens": 77,
        }
        report = self._report(events=[self._usage_event(msg)])
        known = report["usageTokens"]["known"]
        self.assertEqual(known["cacheWrite"], 77)
        self.assertEqual(known["cacheRead"], 0)

    def test_cache_write_priority_usage_over_fallbacks(self):
        msg = {
            "agent": "impl",
            "usage": {"input": 5, "cache": {"write": 11}},
            "usageKnown": True,
            "cacheWriteTokens": 22,
            "cacheCreationTokens": 33,
        }
        report = self._report(events=[self._usage_event(msg)])
        self.assertEqual(report["usageTokens"]["known"]["cacheWrite"], 11)

    # -- defecto 7: zonas horarias mezcladas --------------------------------

    NAIVE_START = "2026-01-01T10:00:00.000"
    NAIVE_FINISH = "2026-01-01T10:00:12.500"
    ZULU_START = "2026-01-01T10:00:00.000Z"
    ZULU_FINISH = "2026-01-01T10:00:12.500Z"

    def test_duration_mixed_naive_aware_is_none(self):
        self.assertIsNone(
            extract_metrics._duration_seconds(self.NAIVE_START, self.ZULU_FINISH))
        self.assertIsNone(
            extract_metrics._duration_seconds(self.ZULU_START, self.NAIVE_FINISH))

    def test_duration_comparable_pairs_stay_exact(self):
        self.assertEqual(
            extract_metrics._duration_seconds(self.ZULU_START, self.ZULU_FINISH), 12.5)
        self.assertEqual(
            extract_metrics._duration_seconds(self.NAIVE_START, self.NAIVE_FINISH), 12.5)
        # Offset distinto (+02:00) pero ambas aware: comparables y exactas.
        self.assertEqual(
            extract_metrics._duration_seconds(
                "2026-01-01T12:00:00+02:00", self.ZULU_FINISH), 12.5)

    def test_build_report_does_not_raise_with_mixed_timezones(self):
        for started, finished in ((self.NAIVE_START, self.ZULU_FINISH),
                                  (self.ZULU_START, self.NAIVE_FINISH)):
            report = self._report(run_rows=[{
                "id": "run-unit", "started_at": started,
                "finished_at": finished,
            }])
            self.assertIsNone(report["durationSeconds"])


class RealEvidenceTestCase(unittest.TestCase):
    """Validación de solo lectura contra las 4 rondas persistentes reales.

    Se omite (skip) si el directorio de evidencias no existe en esta máquina.
    """

    @classmethod
    def setUpClass(cls):
        if not os.path.isdir(DEFAULT_RUNS_DIR):
            raise unittest.SkipTest(
                f"Directorio de evidencias no disponible: {DEFAULT_RUNS_DIR}"
            )
        proc = subprocess.run(
            [sys.executable, SCRIPT, "--runs", DEFAULT_RUNS_DIR],
            capture_output=True, text=True, check=False,
        )
        cls.returncode = proc.returncode
        cls.stderr = proc.stderr
        cls.doc = json.loads(proc.stdout) if proc.returncode == 0 else None

    def test_real_runs_shape(self):
        self.assertEqual(self.returncode, 0, msg=self.stderr)
        self.assertIsNotNone(self.doc)
        self.assertEqual(len(self.doc["summary"]["runs"]), 4)
        self.assertEqual(len(self.doc["reports"]), 4)
        self.assertEqual(self.doc["summary"]["files_processed"], 4)
        # Los archivos auxiliares (build-evidence.json, pre-master) no son rondas.
        for report in self.doc["reports"]:
            self.assertNotIn("build-evidence.json", report["basename"])
            self.assertNotIn("pre-master", report["file"])

    def _report_for(self, marker):
        for report in self.doc["reports"]:
            if marker in report["file"]:
                return report
        self.fail(f"No se encontró reporte para {marker}")

    def test_real_agents_and_durations(self):
        expected = {
            "acceptance-deep-final-93ddb259": (7, 75.027),
            "acceptance-java-final-e8d06666": (7, 154.309),
            "acceptance-seclab-cdf7aead": (7, 273.033),
            "acceptance-phase4-rea-d9604d2e": (1, 25.566),
        }
        for marker, (agents, duration) in expected.items():
            report = self._report_for(marker)
            self.assertEqual(
                report["agentsCount"], agents,
                msg=f"{marker}: agentes {report['agentsCount']} != {agents}",
            )
            self.assertAlmostEqual(
                report["durationSeconds"], duration, delta=0.002,
                msg=f"{marker}: duración {report['durationSeconds']} != {duration}",
            )
            self.assertTrue(report["runId"], msg=f"{marker}: runId vacío")
            self.assertTrue(report["threadId"], msg=f"{marker}: threadId vacío")

    def test_real_rea_round_has_zero_reservations_without_error(self):
        report = self._report_for("acceptance-phase4-rea-d9604d2e")
        self.assertEqual(report["reservations"]["totalReservations"], 0)
        self.assertEqual(report["reservations"]["byState"], {})
        self.assertEqual(report["reservations"]["atRiskMaxTokens"], 0)
        self.assertEqual(self.returncode, 0)

    def test_real_runs_have_authentic_usage_events(self):
        for report in self.doc["reports"]:
            self.assertGreater(
                report["events"]["eventsTotal"], 0,
                msg=f"{report['basename']}: sin eventos",
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
