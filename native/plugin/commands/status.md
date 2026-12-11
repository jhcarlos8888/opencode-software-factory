---
description: Estado y capacidades disponibles del piloto nativo de la fábrica.
allowed-tools: mcp__plugin_factory_planner__pilot_status
---

# Estado del piloto nativo

Consulta `pilot_status` del MCP planner y resume las capacidades disponibles y las pendientes.

- No consultes bases de datos activas, secretos ni configuración global.
- No confundas el piloto con el servicio anterior del Control Center: son capas distintas y el piloto no certifica nada por sí solo.
- Presenta el estado real: capacidades disponibles, pendientes documentadas y bloqueos. No simules porcentajes, agentes activos ni resultados de pruebas.
