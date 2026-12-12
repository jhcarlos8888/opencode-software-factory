---
name: workflow
description: Aplica el flujo de análisis de Software Factory Native sin doble orquestación.
disable-model-invocation: true
---
Usa el planificador de la fábrica para seleccionar los especialistas pertinentes; evita delegación rutinaria y repetición de evidencia. Claude Code conserva la coordinación. Los especialistas del piloto solo analizan mediante MCP de lectura; Implementer y Tester son consultivos. No autorices escrituras ni ejecuciones por este plugin: la escritura/pruebas son de la sesión principal con autorización del usuario, y la delegación/auditoría reales exigen los gates del operador (bloqueadas por defecto). Usa los resultados como propuestas y no inventes evidencias ni handoffs. Si falta capacidad, indica el bloqueo exacto.