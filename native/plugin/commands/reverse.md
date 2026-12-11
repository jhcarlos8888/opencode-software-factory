---
description: Delega en el especialista Reverse la reconstrucción estática de flujos y dependencias de un sistema.
argument-hint: "[qué reconstruir o entender]"
allowed-tools: mcp__plugin_factory_filesystem__*
---

# Ingeniería inversa de la fábrica

Delega en el subagente `factory:reverse` con el objetivo delimitado ($ARGUMENTS), contexto suficiente y el alcance de la reconstrucción solicitada.

- Entrega estática de solo lectura: el especialista solo tiene el MCP filesystem; las herramientas REA (binarios/APKs) no están habilitadas en este perfil — si se piden, debe declarar la herramienta que falta.
- Exige su formato: HANDOFF-ID (o su ausencia declarada), rutas y símbolos consultados, flujo reconstruido, evidencias y límites.
- No presentes la reconstrucción como ejecución verificada: distingue lo observado en código de lo inferido.
