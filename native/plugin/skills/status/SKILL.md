---
name: status
description: Comprueba las capacidades disponibles del piloto nativo de Software Factory.
disable-model-invocation: true
allowed-tools:
  - Bash(node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs:*)
  - mcp__plugin_factory_router__router_status
---
Consulta pilot_status del MCP planner y, para el estado de activación de ESTE proyecto, ejecuta `node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs status --project <raíz>` (raíz canónica, ¿activada?, perfil, estado único y fuente, proveedores habilitados, gateway registrado≠disponible). `/factory:status` invoca esta skill: no existe un comando duplicado. Distingue por capacidad: implementada, verificada por contrato, verificada con proveedor real, certificada, pendiente o bloqueada — nunca colapses esos niveles en un "funciona". No consultes bases de datos activas, secretos ni configuración global. No confundas el plugin con el servicio anterior (Control Center).

MCP externos (paridad, evidencia 2026-12-12): Context7 y Playwright están **certificados en coordinador/subagentes** (conectados y con llamadas reales); REA está certificado **por CLI** en reverse/architect, no como MCP base (coste de esquemas medido ~489k tokens; vía por-agente no despachó). Dentro de especialistas delegados sandbox, Context7 va adjunto sin despacho certificado del hijo y Playwright/REA no se adjuntan: repórtalo como frontera, nunca como disponible. El Auditor clasifica cada herramienta externa (allow/ask/deny explícitos).