# Software Factory — Claude Native Edition (`native/`)

Plugin `factory` para Claude Code (marketplace local `factory-local`, instalación `factory@factory-local`) más su runtime, builder y suite. Claude Code es el único coordinador; no hay segundo orquestador. Estado (2026-12-13, Misión VIII): experimental **0.1.0-rc.6**, **sin certificación integral** (B contingencia y C auditoría/remediación bloqueados; ASE bloqueado) — ver la matriz del [README principal](../README.md) y los docs `19-mision-v.md`, `20-mision-vi.md`, `21-mision-vii.md`, `22-mision-viii.md` `23-mision-ix.md`, `24-mision-x.md` y `25-cierre-tecnico-rc6.md` en `../docs/claude-native-factory/`.

## Qué hay aquí

- `plugin/` — fuente del plugin: 7 agentes consultivos, 19 comandos `/factory:*`, 3 skills invocables (`plan`, `status`, `workflow`) + 13 skills de referencia preservadas, 9 servidores MCP declarados (6 internos: `filesystem`, `planner`, `ledger`, `delegate`, `audit`, `router`; externos: `context7`, `playwright` vía lanzador portable sin descargas, `rea_lite` propio sobre la CLI de REA — ver `../docs/claude-native-factory/18-mision-iv.md`, `19-mision-v.md` y `20-mision-vi.md`), hooks del auditor determinista.
- `runtime/` — servidores MCP y gateway FAMR (TypeScript compilado por el builder): identidad upstream auténtica validada pre-entrega, consumo desconocido ⇒ error jamás 0/0, política vinculante por credencial con reserva atómica, sandbox bwrap obligatorio en ruta Claude real.
- `build.py` — empaqueta `dist/factory` + marketplace (rechaza sobrescribir artefacto existente).
- `models.py` — CLI **humana** de administración (export/import con doble hash, proveedores, cuotas, grants sandbox, tokens gateway). Ningún MCP la invoca.
- `test_pilot.py` — suite de contrato/sintéticos: **59/59** (2026-12-13, también con `-W error::ResourceWarning`), incluidos eventos sintéticos del SDK para el adaptador Claude y fixtures fail-closed de REA-lite.

## Rutas reales (todas bloqueadas por defecto; gates del operador)

- **Delegación Claude**: vía gateway FAMR loopback (`scripts/run-factory-gateway.sh` desde la raíz del repo) + credencial efímera con política + sandbox. Proveedor elegible verificado: OpenRouter gratuito. Groq deshabilitado (TPM free + auxiliares no reconciliables); NVIDIA no habilitado por términos.
- **Delegación OpenCode auxiliar**: contrato aprobado, aceptación productiva pendiente.
- **Auditoría real**: el adaptador entrega solo el `result` terminal auténtico del SDK (Misión VI: antes concatenaba narraciones y el parser descartaba JSON válidos). Intentos reales acotados produjeron hallazgos/cobertura parcial pero terminaron `incomplete` (presupuesto de validación, cooldown free tier, consumo desconocido puntual): **no certificada**, sin remediación. Un run `incomplete` puede reanudarse con `audit_run_real` + `resumeRunId` (mismo perfil/proyecto, consumo histórico reconciliado por segmento, lock con propiedad verificable); `audit_preflight` diagnostica elegibilidad y ventana sin invocar. `FACTORY_AUDIT_DEBUG_LOG` es opt-in, 0600, con retención acotada, redacción y solo metadatos/hash (sin fragmentos crudos).
- **LM Studio**: servidor apagado; `python3 ../scripts/lmstudio-probe.py` (desde la raíz) verifica la ruta cuando el operador lo inicie. Contingencia no certificada.

## Verificación

```bash
python3 native/build.py            # sin dist previo (el builder no sobrescribe)
python3 -W error::ResourceWarning -m unittest native.test_pilot   # 67/67 sin ResourceWarning
python3 scripts/provision-provider-secrets.test.py   # 8/8
claude plugin validate native/dist/factory --strict
claude plugin validate native/dist --strict
(cd control-center && npm run verify)
python3 scripts/lmstudio-probe.py --state-dir "$STATE"   # rc=2 si LM Studio está apagado (esperado)
```

La documentación pública oficial es el README raíz; este archivo no debe contradecirlo. La guía anterior de la edición clásica se conserva íntegra en `README-legacy.md`.
