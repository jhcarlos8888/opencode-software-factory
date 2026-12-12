# Matriz final de capacidades — Claude Native Factory

Fecha: 2026-12-12 (FAMR fase 2). Base: tras `d969410`; test_pilot 27/27, validate --strict ×2 PASS, `npm run verify` exit 0. Inferencia Claude/OpenRouter del usuario (~12 s) = conectividad, no certificación de herramientas/adaptador.

Niveles (excluyentes y honestos — una capacidad se reporta en su nivel MÁXIMO alcanzado):

- **I** = Implementado (código existe, sin verificación completa)
- **VL** = Verificado localmente (pruebas deterministas offline: 16/16 en `native/test_pilot.py`)
- **VS** = Verificado mediante simulación (E2E con mocks/procesos controlados, sin gasto)
- **VR** = Verificado en sesión real de Claude Code (`--plugin-dir`, sondas documentadas)
- **C** = Certificado (verificación integral con evidencia persistida; aún nada llega aquí con motores reales)
- **BA** = Bloqueado por autorización explícita pendiente del usuario

## Capacidades

| Capacidad | Nivel | Evidencia |
|---|---|---|
| Carga de agentes con restricción efectiva de tools | **VR** | Sonda 2 (sesión real, solo MCP filesystem; guarda de traversal activa) |
| Skills nativas invocables | **VR** | Sonda 3 (`/factory:status`) |
| Comandos `/factory:*` (9) + 2 skills | **VL+VR** | Sondas 3 y 7; aserciones de inventario |
| Planificador adaptativo (roster/olas deterministas) | **VL** | `test_planner` + plan_task reutiliza `planTask` real |
| Detección de intención de seguridad | **VL** | 4 casos deterministas (full_audit/remediation/ambigüedad→clarificación) |
| Ledger aislado (fail-closed de BD, autoridad de proyecto por runtime, procedencia declared/runtime/observed/simulated) | **VL** | `test_ledger*`: symlink rechazado, proyecto ajeno rechazado, redacción en vivo |
| Run ledger (rondas, cancelar/finiquitar, recuperación) | **VL** | `test_run_ledger` (roster inválido, ronda cerrada, recuperación) |
| Handoffs con mecanismos originales (SHA-256/longitudes, identidad real de destinatario) | **VL** | `test_handoff_integrity_usage`: `toAgentRunId` real del roster, descriptor consultable |
| Integridad SQLite (quick_check/foreign_key_check) | **VL** | `verify_integrity` sobre BD aislada |
| Uso observado (JSON estructurado, sin regex) | **VL** | evento `usage-tokens` + `get_usage` con modos (real=bloqueado, simulado=sin consumo) |
| Inventario de grants (solo lectura) | **VL** | `list_grants` desde `historicalPermissionInventory` real; cambios = humanos |
| Auditor PreToolUse: matcher universal, catálogo cerrado, contención canónica | **VR** | Son­das 5/6/8: `.env` denegado, escritura externa denegada, WebFetch interceptado, ask estructural |
| Política Git (commit/push/merge/rebase/reset/revert/tag → ask explícito) | **VL** | aserción `git push origin main` → `permissionDecision:"ask"` |
| Recibos PostToolUse con detección de alteraciones (cadena hash, dir 0700/archivo 0600, identificación de sesión, modo verificación) — propiedad honesta: append-only best-effort tamper-evident, NO inmutabilidad de SO | **VL** | `test_receipts_post_tool_use` (cadena, permisos, verificación íntegra y alteración detectada en el índice exacto) |
| Delegación OpenCode: preparación validada (ronda, roster, modelo de asignaciones) | **VL** | `test_delegate` |
| Delegación OpenCode: cliente real contra proceso controlado (sesión auténtica, validación de turno, uso) — con prevención de ejecuciones duplicadas (solo queued/failed reintentables) | **VS** | `test_delegate_execution_mock` (mock `opencode serve`; duplicado rechazado) |
| Cancelación inter-proceso efectiva (interrupt + DELETE + SIGTERM) | **VS** | `test_effective_cancellation` (mock lento cancelado a los ~3 s desde otra sesión) |
| Perfiles multiproveedor (`profiles.json` editable por el usuario, bloqueo por perfil) | **VL** | `test_profiles_functional` (perfil anthropic bloquea delegación con flags activos) |
| **FAMR fase 2**: endurecimiento A1–A10 + guardia en delegate/audit con reserva/liquidación transaccional y telemetría vinculada (VC); adaptador Claude extraído `claude-adapter.mts` con contrato y fail-closed sin SDK (VC, no real); gateway Anthropic mínimo loopback+auth con traducción tipada (VC contra upstream falso, sin proveedor real) |
| **FAMR fase 1**: registro persistente proveedores/modelos/prefs, router determinista MCP (`factory_router`) con circuit-breakers/cooldowns y decisiones-snapshot, descubrimiento declarado, perfiles personalizados persistidos, IDs multiproveedor, doble hash de autorización, CLI empaquetada; comandos `/factory:providers|quota|router|benchmark`; gateway Anthropic solo diseño |
| Gestión centralizada de modelos: CLI humana `native/models.py` (export/import con preview+`--expect-hash`/revert/migrate-from-original/catalog/validate; state-dir canónico, backups 0600 O_EXCL, validación estricta, borrado transaccional de favoritos) + `get_model_config` solo-lectura + comandos `/factory:models|favorites|assign|profile` | **VL** | `test_model_config_management` + `test_catalog_and_migration` (24/24); manual `10-manual-modelos.md`; inventario `09-continuidad-ember.md` |
| Auditoría de seguridad: orquestador real completo en simulación (6 fases, validadores oficiales, presupuestos con reservas) — perfiles quick/standard/deep con presupuestos por perfil (perfil desconocido: fail-closed) | **VS** | `test_audit_simulation` + `test_audit_profiles_and_cancel` |
| Identidad de simulación persistida (`executionMode` en consulta; sim-* nunca se reetiqueta) | **VL** | `audit_get_run` con nota explícita; aserción de nota |
| Cancelación inter-proceso de auditorías (`cancelled_by_user` detectado por el orquestador en curso) | **VS** | `test_audit_effective_cancel` (run lento cancelado desde otra sesión; doble cancelación rechazada) |
| Remediación y revalidación completas (hallazgo confirmado → cambio → ejecución vinculada → plan → doble verificador cross-engine con evidencia nativa → `verified_fixed` con recibos) | **VS** | `test_remediation_cycle` (módulos originales `security-audit-focused-*`; BD aislada con evidencia persistida) |
| Marketplace local con estructura oficial | **VL** | `claude plugin validate native/dist --strict` PASS |
| Builder reproducible (esbuild local del lockfile) | **VL** | build + 16/16 tras reconstrucción |
| Regresión legada intacta | **VL** | `npm run verify` exit 0 (dos veces; 687 ✔, 26 PASS) |
| Instalación/desinstalación reales del marketplace | **BA** | denegada por el clasificador de permisos: registra configuración global persistente; requiere tu autorización explícita |
| Delegación OpenCode RUTA PRODUCTIVA (gates: autorización humana + presupuesto + perfil + binario; presupuesto excedido → failed) | **VL (contrato)** / **BA** (proveedor real) | `test_real_engine_route`: bloqueos por gate, ejecución real-mode con tope y handoff observado, exceso → failed+evento |
| Auditoría RUTA PRODUCTIVA (`audit_run_real`: roster autoritativo, perfiles, presupuestos, cancelación; motor claude fail-closed documentado) + remediación real (`audit_remediation_real`, evidencia nativa) | **VL (contrato E2E sin cuota)** / **BA** (proveedor real) | `test_real_audit_route_and_certifier`: run real-* completo 6 fases + verified_fixed |
| Perfiles por ejecución con grants auto-permitidos | **BA** (diseño registrado) | no existe callback de aprobación humana hacia el hook; requiere siembra explícita del usuario o SDK — no se implementa por argumentos del modelo |
| Sandbox bwrap | **BA** (el orquestador lo rechaza fail-closed: `sandbox_not_implemented`) | integración productiva pendiente |
| Certificador determinista (`evaluate_certification` + `/factory:certify` que delega en él) | **VL** | evaluación por código con negativas probadas: simulación → BLOQUEADO modalidad_real; run inexistente → error; run real completo → CERTIFICABLE |
| Retirada de la UI (Fase 12) | **I** (prohibida hasta paridad) | — |

## Pruebas que requieren tu autorización explícita

| # | Prueba | Modelos que usaría | Presupuesto máximo estimado | Evidencia que producirá |
|---|---|---|---|---|
| 1 | Instalación/desinstalación real del marketplace local (`claude plugin marketplace add native/dist` → `plugin install factory@factory-local` → uso → `uninstall` → `marketplace remove`) | ninguno (sin LLM) | 0 tokens | configuración tocada y restaurada (diff antes/después), lista de plugins con y sin el plugin, artefacto instalado íntegro |
| 2 | Delegación real a OpenCode (una ronda, un especialista, p. ej. architect sobre un proyecto de prueba) | `opencode-go/deepseek-v4.1-flash` (asignación autoritativa) | ≈1 llamada corta: <20k tokens de entrada+salida | sessionId auténtica, eventos estructurados, uso real observado (`usage-tokens` modo real), handoff con hash, verificación de identidad/timeout/cancelación |
| 3 | Auditoría de seguridad real perfil quick (proyecto de prueba pequeño) | roster quick según asignaciones (7 invocaciones mínimas, 12 tope del presupuesto) | ≈12 invocaciones cortas: <200k tokens totales | run `real-*` con fases 1–6, coverage ledger, hallazgos con validadores oficiales, reportes y presupuestos gastados persistidos |
| 4 | Sesión real extendida con el plugin instalado (si autorizas 1) usando los comandos `/factory:*` end-to-end | tu gateway actual (glm-5.3/deepseek) | variable según uso; acotable con `--max-turns` | evidencia de UX nativa completa |

Sin estas autorizaciones, el resto del sistema queda verificado en los niveles VL/VS/VR descritos arriba.

| FAMR fase 3 núcleo/guardia/SDK/gateway multiproveedor | VERIFICADO_CONTRATO | test_famr_guard_failclosed_matrix, test_famr_reservation_blocks_invocation, test_audit_claude_identity_mismatch, test_famr_gateway_and_claude_adapter (30/30); validate ×2 PASS |
| Certificación productiva (proveedores reales) | BLOQUEADO POR DISPONIBILIDAD/AUTORIZACIÓN | ver 12-pruebas-reales-para-chatgpt.md |
