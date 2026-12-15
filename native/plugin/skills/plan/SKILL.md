---
name: plan
description: Planifica una tarea de ingeniería con el planificador adaptativo existente de Software Factory.
disable-model-invocation: true
---
# Plan adaptativo (piloto)
Llama al MCP planner, herramienta plan_task, con la solicitud original. Presenta equipo sugerido, olas y razones; son recomendaciones, nunca autorización para ejecutar. El usuario conserva la elección de especialistas. Para investigar, usa únicamente el MCP filesystem. No ejecutes shell, no modifiques archivos ni llames a otro motor. No afirmes que hay certificación integral: la certificación es por artefactos evaluados (`/factory:certify`) y la integral del núcleo sigue pendiente. La escritura y las pruebas las ejecuta la sesión principal con autorización del usuario (no los especialistas); la auditoría real y la delegación externa existen pero exigen gates del operador — sin ellos, están bloqueadas por defecto.

Al traducir el plan a delegaciones, cada especialista lleva declarados `taskNature` (`read`|`write`|`test`) y `requiresEdit`: el plan indica qué delegaciones escriben, qué grant humano (`ro` por defecto; `rw` solo para build/implementer con edición real) necesita cada una y qué debería devolver a `finish_run` como `objectiveStatus`/`testsStatus`. Recursos de referencia: las skills originales de la fábrica (`.opencode/skills/*`) se conservan como consulta; sus escenarios se evidencian al aplicarlas en delegaciones reales acotadas, no por rutina.
