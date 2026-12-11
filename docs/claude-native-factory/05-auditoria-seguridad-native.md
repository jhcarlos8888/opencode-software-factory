# Fase 9 — Auditoría de seguridad especializada nativa

Estado: slice 2 (simulación completa del flujo real) verificado el 2026-12-11; ejecución real contra motores **bloqueada** pendiente de autorización de presupuesto y paridad certificada.

## Mecanismo

- Quinto servidor MCP `factory-audit` (`native/runtime/audit.mts`, empaquetado a `runtime/audit.mjs`) que **reutiliza el orquestador real** `runSecurityAuditOrchestrator` de `control-center/src/api/security-audit-orchestrator.ts` mediante su única interfaz inyectable `SecurityAuditAgentInvoker`.
- Los **validadores oficiales** de la skill (`validate-findings.cjs`, `validate-coverage-ledger.cjs`, `report-schema.json`) viajan dentro del plugin (`dist/factory/.opencode/skills/security-audit/`); el builder los copia con verificación de fuente regular (sin symlinks) y un banner de esbuild reubica la resolución de `import.meta.url` para que el orquestador los encuentre desde el artefacto.
- Tools: `audit_status`, `audit_run_simulated`, `audit_get_run` (consulta del run persistido, procedencia runtime) y `audit_run_real` — esta última **bloqueada siempre**: `{blocked:true, reason: requiere autorización expresa de presupuesto y paridad certificada}`.

## Qué ejecuta la simulación (verificado)

`audit_run_simulated` corre el orquestador REAL de punta a punta sobre un fixture temporal (creado y destruido por el runtime) con un invoker **determinista etiquetado** (sin motores, sin LLM, sin gasto):

- Reconocimiento (superficies), coverage ledger con unidades semilla, hunters con candidatos y cobertura declarada por rutas autorizadas de la unidad, crítico de parada, verificación de candidatos y de registros (fase 3/5), consolidación con identidad, **reservas de presupuesto** del módulo real (`security-audit-budget`), validadores oficiales ejecutados y `status:"complete"` con `ledgerValidator/findingsValidator: "pass"`, 6 fases completas y cero candidatos pendientes.
- Persistencia en las tablas `security_audit_*` de la **BD aislada** (`FACTORY_STATE_DIR` canónico, fail-closed, sin solapamiento con el estado activo).
- Política `source-only` intacta: el orquestador rechaza `sandboxed-source-and-local-only` con `sandbox_not_implemented` (fail-closed, no se elude).

## Procedencia — tres niveles diferenciados (no se mezclan)

| Nivel | Qué significa | Dónde |
|---|---|---|
| `simulated` | Orquestador real + invoker determinista sobre fixture; **no es resultado de motores ni certificación** | respuesta de `audit_run_simulated` (campo explícito + nota) |
| `observed` | Salida observada por el runtime vía HTTP de un proceso controlado | handoff del delegate (Fase 5) |
| `runtime` | Registro generado por el servidor (IDs, estados, tiempos) | `audit_get_run`, eventos del ledger |

`/factory:security` enruta `full_audit` a la simulación **presentándola siempre como simulación**; la ejecución real se reporta bloqueada. No se sustituye una auditoría integral por una revisión superficial presentada como equivalente.

## Límites honestos

- La simulación valida la **integración y persistencia** del flujo (contratos, fases, presupuestos, validadores, artefactos), no la calidad de hallazgos de motores reales.
- Remediación y revalidación (`security-audit-focused-*`) y la invocación real con roster/productivo quedan para el siguiente slice, junto con la selección de perfil standard/deep.
- Sin `PostToolUse` de recibos todavía (limitación registrada en `02-auditor-hooks.md`).

## Evidencia (2026-12-11)

- `python3 native/test_pilot.py` → **13/13 OK**: `test_audit_simulation` exige `status:"complete"`, 6 fases, ambos validadores `pass`, ≥9 invocaciones repartidas por fase, run persistido consultable por `audit_get_run` (procedencia runtime), `audit_run_real` bloqueado con motivo de presupuesto y run inexistente rechazado.
- Catálogo del Auditor actualizado: `audit_status`/`audit_get_run` → allow; `audit_run_simulated`/`audit_run_real` → ask (cola humana); tool del plugin no catalogada → deny.
- `claude plugin validate native/dist/factory --strict` → PASS; cinco servidores MCP reconocidos (filesystem, planner, ledger, delegate, audit).
- Interrupción por cuota del proveedor (429 OpenCode Go) durante la verificación final: recuperada sin pérdida de cambios; las modificaciones pendientes se preservaron y este incremento las compromete.
