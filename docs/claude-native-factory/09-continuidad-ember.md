# Continuidad integral — Muse Ember (inventario persistente)

Rama `feature/claude-native-factory`. Base `a3b3bf9`. Sin inferencia real (cuota OpenCode Go agotada): solo validación local/contrato. DeepAI/pi NO se integran en la fábrica.

Estados: PENDIENTE / IMPLEMENTADO / VERIFICADO_LOCAL / VERIFICADO_CONTRATO / BLOQUEADO / CERTIFICADO (nada certificado en esta sesión).

## Bloques
| Bloque | Estado | Evidencia |
|---|---|---|
| A1 updated_at favoritos + get_model_config | VERIFICADO_LOCAL | fix en cmd_import/cmd_revert (updated_at); test_ledger+test_model_config_management OK |
| A2 gestor modelos (borrado favoritos, plantillas sin marcadores, validación, state-dir canónico, --apply≠autorización por sí solo → hash de preview, backups O_EXCL 0600, txn+concurrencia, preparada/autorizada/aplicada) | VERIFICADO_LOCAL | 6 negativas nuevas + borrado real de favoritos + hash/concurrencia + symlink/activo; manual en 10-manual-modelos.md |
| A3 checkpoint (build, 23+ tests, validate --strict ×2, diff --check, commit) | VERIFICADO_LOCAL | build OK (dist regenerado, ignorado por git); 23/23 test_pilot OK; validate --strict ×2 PASS; diff --check OK |
| B modelos centralizados (SQLite autoritativa, JSON versionado, precedencias, migración RO selectiva, catálogo declarado con caché, perfiles, comandos, snapshot por run) | VERIFICADO_LOCAL | models.py (export/import/revert/migrate/catalog/validate), get_model_config, comandos models/favorites/assign/profile/config; test_catalog_and_migration (migración RO + catálogo falso con caché/refresh, sin inferencia); manual 10-manual-modelos.md |
| C modalidades estrictas + presupuestos preventivos + certificador determinista | VERIFICADO_CONTRATO (a3b3bf9) | test_real_engine_route/test_real_audit_route_and_certifier |
| D OpenCode productivo / Claude `claude_engine_not_implemented_productively` | OpenCode VERIFICADO_CONTRATO; Claude VERIFICADO (contrato+sintético+1 real gratuito vía gateway FAMR, 2026-12-12) — certificación integral pendiente | 13-fase-b |
| E auditor/grants/bwrap/recibos | grants+bwrap BLOQUEADO técnico (sin callback humano→hook); recibos VERIFICADO_LOCAL | 08-limitaciones |
| F auditoría especializada quick/standard/deep | VERIFICADO_CONTRATO (sim+contrato) | test_audit_* |
| G instalación/paridad | marketplace VERIFICADO_LOCAL (validate); instalación real BLOQUEADO por autorización | 07-matriz |
| H niveles 1-2 | VERIFICADO_LOCAL/CONTRATO | test_pilot 24/24; npm run verify (control-center) exit 0 sin llamadas a modelos |
| H nivel 3 PR-A..PR-F | BLOQUEADO POR DISPONIBILIDAD/AUTORIZACIÓN (no ejecutar) | 08-limitaciones |
| I regresión final (test_pilot, validate×2, npm run verify si no consume inferencia, diff --check) | VERIFICADO_LOCAL | 24/24 OK; validate --strict ×2 PASS; npm run verify exit 0; git diff --check OK (2026-12-12) |

## Registro
- 2026-12-12: inicio. Estado git confirmado: 3 modificados + 5 nuevos (los 8 de la instrucción). Sin descartar cambios.
- 2026-12-12: Bloque A cerrado y verificado (23/23, validate ×2 PASS). Checkpoint 1 (5b9f50d).
- 2026-12-12: FAMR fase 2 — correcciones A1–A10 (coste desconocido jamás, unión restrictiva, anclas, ranking provider-first, reserva transaccional, telemetría vinculada a execution_agents, cooldowns por alcance, recover solo expiración + CLI humana), guardia router en delegate/audit, adaptador Claude extraído con contrato (fail-closed sin SDK/queryFn), gateway Anthropic mínimo loopback verificado por contrato, comando /factory:gateway. 27/27 tests. Siguen bloqueados: proveedor real, benchmarks, gateway productivo, adaptador Claude real, grants, bwrap.
- 2026-12-12: Checkpoint FAMR — valid_model_id multiproveedor; perfiles+registro persistidos; doble hash (estado+propuesta); ruta SQLite canónica completa; models.py empaquetado en el plugin (`scripts/models.py`); servidor MCP `factory_router` (discover/select/attempts/recover/decisiones) + comandos providers/quota/router/benchmark; diseño gateway en 11-famr-router.md. Adaptador Claude/gateway/grants/bwrap siguen BLOQUEADOS (fail-closed explícito). 25/25 tests.
- 2026-12-12: Checkpoint 2 — test_catalog_and_migration (B4/B5 sin inferencia), regresión final completa verde (24/24, verify legacy exit 0, validate ×2, diff --check). D2 (adaptador Claude productivo) permanece BLOQUEADO: `runClaudeAgent`/`createSecurityAuditInvoker` de execution.ts están acoplados a RuntimeState+skills-plugin+MCP del backend; puerto fiel sin proveedor real no es verificable en esta sesión — fail-closed `claude_engine_not_implemented_productively` conservado (ver 08). Grants/bwrap: BLOQUEADO técnico documentado. Nivel 3 (PR-A..F): BLOQUEADO POR DISPONIBILIDAD/AUTORIZACIÓN.
- 2026-12-12: FAMR fase 3 — núcleo `router-select.mts` compartido; guardia fail-closed (BD ilegible ⇒ bloqueado; legacy solo con `FACTORY_ROUTER_ALLOW_LEGACY=1`); delegate no invoca si la reserva se rechaza; adaptador Claude con SDK empaquetado por alias esbuild (probe offline OK desde copia fuera del repo), identidad observada/autorizadas-vs-usadas/usage-null; gateway multiproveedor con failover pre-respuesta y cooldown de proveedor ante 429; CLI humana discover/provider-connect/provider-revoke/quota-view/decisions-view. 31/31 tests, validate ×2 PASS, npm verify exit 0. Sin inferencia real; certificación productiva BLOQUEADA (procedimiento en 12-pruebas-reales-para-chatgpt.md).
- 2026-12-12: Misión integral Fase B (`683147b`,`822b22f`,`bc6f170`; detalle `13-…md`): delegación Claude real vía gateway (subproceso, credencial efímera, reserva única, identidad estricta, cancelación/timeout); 48/48 tests sin ResourceWarnings; secretos del operador aprovisionados a `providers.env` (4 referencias, valores nunca al contexto); inferencia real verificada OpenRouter free (1 caso acotado) y transporte Groq Node; NVIDIA/LMStudio/benchmark E/certificación F pendientes. Backend verify exit 0.
