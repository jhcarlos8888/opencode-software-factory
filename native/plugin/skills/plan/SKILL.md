---
name: plan
description: Planifica una tarea de ingeniería con el planificador adaptativo existente de Software Factory.
disable-model-invocation: true
---
# Plan adaptativo (piloto)
Llama al MCP planner, herramienta plan_task, con la solicitud original. Presenta equipo sugerido, olas y razones; son recomendaciones, nunca autorización para ejecutar. El usuario conserva la elección de especialistas. Para investigar, usa únicamente el MCP filesystem. No ejecutes shell, no modifiques archivos ni llames a otro motor. No afirmes que hay certificación, handoffs persistidos o ejecución real. Si se requiere trabajo con escritura, pruebas o auditoría de seguridad completa, informa que esas rutas siguen pendientes de integración.