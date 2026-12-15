---
description: Análisis de coordinación consultivo del especialista Build (equipo, secuencia y verificaciones propuestas).
argument-hint: "[tarea o problema]"
allowed-tools:
  - mcp__plugin_factory_filesystem__*
  - mcp__plugin_factory_planner__*
---

# Coordinación consultiva de la fábrica

Delega en el subagente `factory:build` con la tarea ($ARGUMENTS), el contexto del proyecto y los criterios de aceptación. Build es consultivo: analiza, propone equipo (contrastándolo con `plan_task` del planner si aplica), secuencia, verificaciones exigibles y riesgos — **no ejecuta orquestación** ni escribe nada.

Reglas:
- La coordinación efectiva la conserva esta sesión de Claude Code; no convoques a los siete especialistas por rutina.
- El informe debe separar verificado, inferido y pendiente, y proponer qué evidencia reutilizar sin repetir verificaciones.
- Ninguna propuesta de este comando autoriza escrituras, pruebas ejecutadas o despliegues; las decisiones humanas van por el flujo nativo de permisos.
- Toda delegación propuesta declara `taskNature`/`requiresEdit`; solo build/implementer escriben (grant `rw` humano + edición en el perfil efectivo verificados) y el cierre declara `objectiveStatus`/`testsStatus` honestos. Instrucciones cortas por rutas, sin pegar código ni diffs enteros.
