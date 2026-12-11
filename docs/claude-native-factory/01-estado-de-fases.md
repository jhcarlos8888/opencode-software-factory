# Estado de fases — Claude Native Factory

Última actualización: 2026-12-11. Este archivo es el punto de entrada del estado de la migración. Cada fase cerrada debe registrar aquí su evidencia real (comandos ejecutados y resultados) antes de marcarse completa.

| Fase | Descripción | Estado | Evidencia / referencia |
|---|---|---|---|
| 0 | Auditoría y matriz de paridad | **COMPLETADA** (documento) | `00-inventario-y-matriz-de-paridad.md`; validaciones re-ejecutadas: `claude plugin validate` PASS sobre fuente (3 skills) y dist (16 skills) |
| 1 | Plugin nativo completo (agentes con contrato íntegro, skills, commands) | **EN CURSO** — agentes con contrato íntegro y 3 comandos de solo lectura hechos; falta carga real en sesión | Verificación 2026-12-11 abajo |
| 2 | Fachada de servicios + SQLite aislada (run ledger, recibos, permisos, handoffs, presupuestos, cancelación) | PENDIENTE | Prerrequisito de 3, 4, 8, 9 |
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
