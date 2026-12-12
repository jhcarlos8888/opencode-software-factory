# Software Factory — Claude Native Edition (`native/`)

Plugin `factory` para Claude Code (marketplace local `factory-local`, instalación `factory@factory-local`) más su runtime, builder y suite. Claude Code es el único coordinador; no hay segundo orquestador. Estado (2026-12-12, Misión II): experimental, **sin certificación integral** — ver la matriz de capacidades del [README principal](../README.md) y el detalle en `docs/claude-native-factory/14-fase-i-ii.md` y `15-mision-ii-fases-iii-vii.md`.

## Qué hay aquí

- `plugin/` — fuente del plugin: 7 agentes consultivos, 19 comandos `/factory:*`, 3 skills invocables (`plan`, `status`, `workflow`) + 13 skills de referencia preservadas, 9 servidores MCP declarados (6 internos: `filesystem`, `planner`, `ledger`, `delegate`, `audit`, `router`; externos: `context7`, `playwright` vía lanzador portable sin descargas, `rea_lite` propio sobre la CLI de REA — ver `../docs/claude-native-factory/18-mision-iv.md`), hooks del auditor determinista.
- `runtime/` — servidores MCP y gateway FAMR (TypeScript compilado por el builder): identidad upstream auténtica validada pre-entrega, consumo desconocido ⇒ error jamás 0/0, política vinculante por credencial con reserva atómica, sandbox bwrap obligatorio en ruta Claude real.
- `build.py` — empaqueta `dist/factory` + marketplace (rechaza sobrescribir artefacto existente).
- `models.py` — CLI **humana** de administración (export/import con doble hash, proveedores, cuotas, grants sandbox, tokens gateway). Ningún MCP la invoca.
- `test_pilot.py` — suite de contrato/sintéticos: **52/52** (2026-12-12).

## Rutas reales (todas bloqueadas por defecto; gates del operador)

- **Delegación Claude**: vía gateway FAMR loopback (`scripts/run-factory-gateway.sh` desde la raíz del repo) + credencial efímera con política + sandbox. Proveedor elegible verificado: OpenRouter gratuito. Groq deshabilitado (TPM free + auxiliares no reconciliables); NVIDIA no habilitado por términos.
- **Delegación OpenCode auxiliar**: contrato aprobado, aceptación productiva pendiente.
- **Auditoría real**: ejecuta por fin contra el gateway (identidad/uso/sandbox); Quick incompleta por truncamiento JSON del único proveedor elegible (certificador BLOQUEADO, sin fingerprint no hay remediación).

## Verificación

```bash
python3 native/build.py            # sin dist previo (el builder no sobrescribe)
python3 native/test_pilot.py       # 52/52
python3 scripts/provision-provider-secrets.test.py   # 8/8
claude plugin validate native/dist/factory --strict
claude plugin validate native/dist --strict
```

La documentación pública oficial es el README raíz; este archivo no debe contradecirlo. La guía anterior de la edición clásica se conserva íntegra en `README-legacy.md`.
