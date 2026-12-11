# Estado de fases — Claude Native Factory

Última actualización: 2026-12-11. Este archivo es el punto de entrada del estado de la migración. Cada fase cerrada debe registrar aquí su evidencia real (comandos ejecutados y resultados) antes de marcarse completa.

| Fase | Descripción | Estado | Evidencia / referencia |
|---|---|---|---|
| 0 | Auditoría y matriz de paridad | **COMPLETADA** (documento) | `00-inventario-y-matriz-de-paridad.md`; validaciones re-ejecutadas: `claude plugin validate` PASS sobre fuente (3 skills) y dist (16 skills) |
| 1 | Plugin nativo completo (agentes con contrato íntegro, skills, commands) | **COMPLETADA** (carga real certificada con `--plugin-dir`) | Sondas 1-3 del 2026-12-11 abajo |
| 2 | Fachada de servicios + SQLite aislada (run ledger, recibos, permisos, handoffs, presupuestos, cancelación) | **EN CURSO** — slice 1 (ledger de persistencia) hecho | Bitácora 2026-12-11 |
| 3 | Auditor determinista nativo (hooks `PreToolUse` fail-closed + pruebas negativas) | PENDIENTE — **bloqueante** para cualquier capacidad de escritura/shell | Ítems B de la matriz |
| 4 | Orquestación nativa y adaptativa (un solo coordinador) | PENDIENTE | Depende de 2 |
| 5 | OpenCode como motor auxiliar (adaptador, no shell libre) | PENDIENTE | Depende de 2; módulos `opencode-*.ts` reutilizables |
| 6 | Modelos y perfiles multiproveedor | PENDIENTE | Perfiles separados; no tocar `~/.claude/settings.json` |
| 7 | Comandos `/factory:*` y UX | PARCIAL (comienza en Fase 1 con los comandivos de solo lectura) | Ítem F de la matriz |
| 8 | Memoria, continuidad y evidencias | PENDIENTE | Depende de 2 |
| 9 | Auditoría y certificación de seguridad nativa | PENDIENTE | Depende de 2 y 3 |
| 10 | Instalación nativa (marketplace local, actualización, rollback) | PENDIENTE | `factory.py` como referencia de reversibilidad |
| 11 | Certificación y paridad funcional | PENDIENTE | Pruebas nuevas + `npm run verify` legado intacto |
| 12 | Simplificación y retirada controlada de la UI | PENDIENTE — solo tras paridad certificada | Regla de protección explícita |

## Reglas operativas vigentes (recordatorio)

- Rama `feature/claude-native-factory`; prohibido tocar master, el worktree adaptativo, la instalación activa y las BD activas.
- Commits locales acotados como checkpoints; sin push/merge/despliegue.
- El plugin permanece **consultivo y de solo lectura** hasta que la Fase 3 certifique los hooks con pruebas negativas.
- Ninguna autorización por argumento del modelo; los grants provienen del registro persistente.
- Sin gasto contra proveedores reales sin autorización expresa.

## Bitácora

- **2026-12-11** — Fase 0 completada. Cuatro auditorías de solo lectura (backend, definiciones, documentación previa, especificación oficial 2.1.345) sintetizadas en la matriz de paridad. Verificado en persona: árbol limpio en `bd68dc8`; validación oficial PASS en fuente y dist con la aclaración 3-vs-16 skills (el builder envuelve las 13 originales en el dist).
- **2026-12-11** — Fase 1 (incremento 0.2): los 7 agentes nativos llevan su contrato íntegro adaptado (414 líneas totales; HANDOFF-ID o su ausencia declarada, formatos de informe, estados finales del reviewer, protocolo de comando exacto del tester, frontera consultiva explícita). Añadidos `commands/plan|review|status.md` → `/factory:plan`, `/factory:review`, `/factory:status`, todos de solo lectura. Re-ejecutado: `python3 native/test_pilot.py` → 3 grupos OK (incluida nueva aserción de 3 comandos); `claude plugin validate native/dist/factory --strict` → PASS (con el aviso no bloqueante de icono). Sin hooks, sin permisos ampliados, sin llamadas a modelos. Pendiente de Fase 1: carga real de agentes y resolución del namespace de tools dentro de una sesión real de Claude Code.
- **2026-12-11** — Deduplicación y certificación de carga real (incremento 0.3). Eliminados `commands/plan.md` y `commands/status.md` (duplicaban a `skills/plan` y `skills/status`); fuente única autoritativa: las skills, invocables como `/factory:plan` y `/factory:status`; `commands/review.md` se conserva (sin duplicado). Tests OK y validación estricta PASS tras reconstruir. Certificación en sesión real con `claude --plugin-dir native/dist/factory` (sesión temporal aislada, sin instalar nada ni tocar configuración del usuario), en dir temporal `/tmp/factory-probe`, modelo `haiku` (gateway propio):
  - **Sonda 1 (namespace MCP)**: `mcp__plugin_factory_planner__pilot_status` resolvió y devolvió el JSON real del planner (`authorizesExecution:false`).
  - **Sonda 2 (carga de agente + restricción)**: `factory:architect` cargó, cumplió su contrato (primera línea `HANDOFF-ID: ninguno (consulta directa)`), solo tuvo disponibles las tools del MCP filesystem; el servidor rechazó la ruta absoluta con la guarda de traversal. Evidencia adicional: el hilo principal sí conservó Bash → confirmación empírica de que el plugin no restringe el hilo principal (pendiente de Fase 3, como documenta la matriz).
  - **Sonda 3 (skill nativa)**: `/factory:status` invocó `pilot_status` y produjo el resumen honesto de capacidades disponibles/pendientes.
  - Nota de entorno: el gateway propio emite un aviso no bloqueante de ventana de contexto no reconocida para `deepseek-v4.1-flash` (ver Fase 6).
- **2026-12-11** — Fase 2, slice 1 (incremento 0.4): MCP `ledger` de persistencia nativa. Reutiliza `database.ts` (work threads, work messages), `redaction.ts` y `filesystem-guards` (ruta canónica) del backend real, empaquetado con esbuild como `factory-ledger`. **Fail-closed de BD**: exige `FACTORY_STATE_DIR` explícito y se niega a arrancar contra el estado activo de la fábrica (verificado por prueba negativa); `.mcp.json` lo apunta a `${CLAUDE_PLUGIN_DATA}/ledger-state` (aislado del servicio activo). Tools: `ledger_status`, `create_task`, `get_task`, `list_threads`, `record_specialist_report` (lista cerrada de los 7 agentes reales), `record_evidence`. Todo lo persistido pasa por `redactSecrets`; sin tool `execute`; ninguna autorización aceptable por argumento. Corregido durante las pruebas un defecto real (parámetros `content`/`kind` invertidos en `addWorkMessage`, detectado por la aserción de contenido). Verificado: `python3 native/test_pilot.py` → **5/5 OK** (nuevos grupos: fail-closed y flujo completo con redacción de `password=` y `token=sk-…`); `claude plugin validate --strict` → PASS; **Sonda 4 en sesión real** (`--plugin-dir`): `ledger_status` y `create_task` resolvieron, con estado en `~/.claude/plugins/data/factory-inline/ledger-state` y redacción en vivo (`password=[REDACTED]`). Pendiente de Fase 2: run ledger de ejecuciones (`createExecutionRecords`/snapshots), autorizaciones con registro persistente, presupuestos/uso, cancelación y continuación, handoffs con `orchestration.ts`.
