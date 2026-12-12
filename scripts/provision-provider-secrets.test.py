#!/usr/bin/env python3
"""Pruebas del aprovisionamiento de secretos: jamás imprime valores y
escribe el destino con permisos 600 (valores sintéticos de prueba)."""
from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("provision-provider-secrets.py")
SPEC = importlib.util.spec_from_file_location("provision_provider_secrets", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("No se pudo cargar provision-provider-secrets.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

FAKE_OR = "FAKEVALUE-openrouter-for-test-0001"
FAKE_GROQ = "FAKEVALUE-groq-for-test-0002"
FAKE_NV = "FAKEVALUE-nvidia-for-test-0003"


class ProvisionSecretsTests(unittest.TestCase):
    def test_label_pairs_and_keyval_parse(self):
        text = (
            "OpenRouter\n\n" + FAKE_OR + "\n\n"
            "Groq\n" + FAKE_GROQ + "\n"
            "NVIDIA_API_KEY=" + FAKE_NV + "\n"
        )
        parsed = MODULE.parse_source(text, {})
        self.assertEqual(parsed["OPENROUTER_API_KEY"], FAKE_OR)
        self.assertEqual(parsed["GROQ_API_KEY"], FAKE_GROQ)
        self.assertEqual(parsed["NVIDIA_API_KEY"], FAKE_NV)

    def test_multiword_label_open_router(self):
        parsed = MODULE.parse_source("Open Router\n" + FAKE_OR + "\nOpenCode Go\nFAKEVALUE-go-for-test\n", {})
        self.assertEqual(parsed["OPENROUTER_API_KEY"], FAKE_OR)
        self.assertEqual(parsed["OPENCODE_GO_API_KEY"], "FAKEVALUE-go-for-test")

    def test_unknown_label_gets_slug_env(self):
        parsed = MODULE.parse_source("ProveedorX\nFAKEVALUE-x-for-test\n", {})
        self.assertEqual(list(parsed), ["FACTORY_PROVIDER_KEY_PROVEEDORX"])

    def test_cli_writes_600_and_never_prints_values(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d, "keys.txt")
            dst = Path(d, "secrets", "providers.env")
            src.write_text("OpenRouter\n" + FAKE_OR + "\n")
            r = subprocess.run(
                [sys.executable, str(SCRIPT), "--source", str(src), "--dest", str(dst)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            self.assertNotIn(FAKE_OR, r.stdout + r.stderr)
            self.assertIn("env:OPENROUTER_API_KEY", r.stdout)
            self.assertEqual(dst.read_text().strip(), "OPENROUTER_API_KEY=" + FAKE_OR)
            self.assertEqual(os.stat(dst).st_mode & 0o777, 0o600)
            self.assertEqual(os.stat(dst.parent).st_mode & 0o777, 0o700)
            # Sin --force no sobrescribe.
            r2 = subprocess.run(
                [sys.executable, str(SCRIPT), "--source", str(src), "--dest", str(dst)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertEqual(r2.returncode, 2)
            self.assertNotIn(FAKE_OR, r2.stdout + r2.stderr)


if __name__ == "__main__":
    unittest.main()
