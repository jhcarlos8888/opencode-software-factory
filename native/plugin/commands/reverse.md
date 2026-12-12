---
description: Delega en el especialista Reverse la reconstrucción estática de flujos y dependencias de un sistema.
argument-hint: "[qué reconstruir o entender]"
allowed-tools:
  - mcp__plugin_factory_filesystem__*
  - mcp__plugin_factory_context7__*
---

# Ingeniería inversa de la fábrica

Delega en el subagente `factory:reverse` con el objetivo delimitado ($ARGUMENTS), contexto suficiente y el alcance de la reconstrucción solicitada.

- Entrega de solo lectura sobre código fuente (MCP filesystem + Context7 para APIs/versiones). Para artefactos compilados/empaquetados, el especialista usa REA por su **CLI oficial** (`rea`, skill `reverse-engineer-anything` preservada), estático primero y distinguiendo artefacto vs ejecución dinámica; lo dinámico/captura requiere aislamiento y autorización (Auditor: ask). El MCP de REA no va en el manifiesto base por coste medido (~489k tokens de esquemas); no declares análisis REA sin evidencia real de comando ejecutado.
- Exige su formato: HANDOFF-ID (o su ausencia declarada), rutas y símbolos consultados, flujo reconstruido, evidencias y límites.
- No presentes la reconstrucción como ejecución verificada: distingue lo observado en código de lo inferido.
