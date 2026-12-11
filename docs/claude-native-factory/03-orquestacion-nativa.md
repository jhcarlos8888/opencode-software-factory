# Fase 4 — Orquestación nativa y adaptativa

Estado: contrato vigente y materializado en el piloto (2026-12-11). No hay un segundo orquestador.

## Principio: un único coordinador efectivo

- **Claude Code es el coordinador de toda tarea normal.** La conversación nativa decide qué hacer, convoca subagentes del plugin según sus descripciones, usa skills bajo demanda y pide permisos al humano por el flujo nativo.
- **La fábrica aporta inteligencia determinista, no orquestación paralela:**
  - `plan_task` (MCP planner): roster y olas sugeridos por el planificador adaptativo real (`planTask`/`adaptiveRosterFromPlan`/`deriveWavePlan`). Son recomendaciones; `authorizesExecution:false` es fijo.
  - Run ledger (MCP ledger): registro de tareas, rondas, evidencias con procedencia y recuperación. Evidencia, nunca ordenes.
  - Auditor (hooks): invariantes fail-closed y clasificación cerrada. Sin él no se habilita escritura/shell.
- **No se convocan los siete agentes por rutina.** El roster adaptativo clasifica la tarea (niveles 1–4); el Cloud Arbiter solo aporta ante discrepancias o consolidación independiente.
- **Reutilización de evidencia**: `get_task`/`get_run` exponen lo ya registrado con su procedencia; no se repiten verificaciones sin justificación, y lo declarado por un modelo nunca se presenta como verificado.

## Flujos especializados completos

Un flujo completo de la fábrica (p. ej. auditoría integral de seguridad) corre como ronda registrada (`start_run`) cuando el usuario lo pide explícitamente, con límites declarados. En el piloto la ejecución real de esos flujos está bloqueada y registrada como tal (`run_delegation` del adaptador OpenCode; `full_audit` del detector de intención). Cuando se habilite, la delegación tendrá: presupuesto acotado, identidad de motor/agente/modelo preservada, eventos estructurados y evidencia persistida — sin bucle Claude→OpenCode→Claude sin límites.

## Regla anti doble orquestación

Si una sesión con el plugin activo empieza a "coordinar coordinadores" (convocar a build para que este convoque agentes), está mal: build es consultivo, la coordinación la conserva la sesión principal. Los contratos de los agentes (`native/plugin/agents/build.md`) lo declaran explícitamente.
