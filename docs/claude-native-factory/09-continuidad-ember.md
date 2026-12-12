# Continuidad integral — Muse Ember (inventario persistente)

Rama `feature/claude-native-factory`. Base `a3b3bf9`. Sin inferencia real (cuota OpenCode Go agotada): solo validación local/contrato. DeepAI/pi NO se integran en la fábrica.

Estados: PENDIENTE / IMPLEMENTADO / VERIFICADO_LOCAL / VERIFICADO_CONTRATO / BLOQUEADO / CERTIFICADO (nada certificado en esta sesión).

## Bloques
| Bloque | Estado | Evidencia |
|---|---|---|
| A1 updated_at favoritos + get_model_config | VERIFICADO_LOCAL | fix en cmd_import/cmd_revert (updated_at); test_ledger+test_model_config_management OK |
| A2 gestor modelos (borrado favoritos, plantillas sin marcadores, validación, state-dir canónico, --apply≠autorización por sí solo → hash de preview, backups O_EXCL 0600, txn+concurrencia, preparada/autorizada/aplicada) | VERIFICADO_LOCAL | 6 negativas nuevas + borrado real de favoritos + hash/concurrencia + symlink/activo; manual en 10-manual-modelos.md |
| A3 checkpoint (build, 23+ tests, validate --strict ×2, diff --check, commit) | VERIFICADO_LOCAL | build OK (dist regenerado, ignorado por git); 23/23 test_pilot OK; validate --strict ×2 PASS; diff --check OK |
| B modelos centralizados (SQLite autoritativa, JSON versionado, precedencias, migración RO selectiva, catálogo declarado con caché, perfiles, comandos, snapshot por run) | PARCIAL previo (get_model_config, comandos nuevos sin build) | ledger.mts diff previo |
| C modalidades estrictas + presupuestos preventivos + certificador determinista | VERIFICADO_CONTRATO (a3b3bf9) | test_real_engine_route/test_real_audit_route_and_certifier |
| D OpenCode productivo / Claude `claude_engine_not_implemented_productively` | OpenCode VERIFICADO_CONTRATO; Claude BLOQUEADO (hueco SDK documentado en 08) | 08-limitaciones |
| E auditor/grants/bwrap/recibos | grants+bwrap BLOQUEADO técnico (sin callback humano→hook); recibos VERIFICADO_LOCAL | 08-limitaciones |
| F auditoría especializada quick/standard/deep | VERIFICADO_CONTRATO (sim+contrato) | test_audit_* |
| G instalación/paridad | marketplace VERIFICADO_LOCAL (validate); instalación real BLOQUEADO por autorización | 07-matriz |
| H niveles 1-2 | EN CURSO | test_pilot |
| H nivel 3 PR-A..PR-F | BLOQUEADO POR DISPONIBILIDAD/AUTORIZACIÓN (no ejecutar) | 08-limitaciones |
| I regresión final (test_pilot, validate×2, npm run verify si no consume inferencia, diff --check) | PENDIENTE | — |

## Registro
- 2026-12-12: inicio. Estado git confirmado: 3 modificados + 5 nuevos (los 8 de la instrucción). Sin descartar cambios.
- 2026-12-12: Bloque A cerrado y verificado (23/23, validate ×2 PASS). Checkpoint 1.
