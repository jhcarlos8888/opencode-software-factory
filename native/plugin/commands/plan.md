---
description: Planifica una tarea con el planificador adaptativo determinista de la fábrica (solo lectura).
argument-hint: "[descripción de la tarea]"
allowed-tools:
  - mcp__plugin_factory_planner__*
  - mcp__plugin_factory_filesystem__*
---

# Plan adaptativo de la fábrica

Llama a `plan_task` del MCP planner con la solicitud original ($ARGUMENTS). Presenta el equipo sugerido, las olas y las razones de la clasificación.

Son recomendaciones de planificación: nunca una orden de ejecutar ni una autorización. El usuario conserva la elección de especialistas y toda decisión de escritura, prueba o despliegue.

Si necesitas investigar el proyecto para contextualizar el plan, usa únicamente el MCP filesystem. No ejecutes shell, no modifiques archivos, no convoques otros motores ni afirmes certificación, handoffs persistidos o ejecución real. Si la tarea exige escritura, pruebas o auditoría de seguridad completa, informa que esas rutas siguen pendientes de integración en el piloto.
