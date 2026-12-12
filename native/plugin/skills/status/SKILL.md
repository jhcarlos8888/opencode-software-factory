---
name: status
description: Comprueba las capacidades disponibles del piloto nativo de Software Factory.
disable-model-invocation: true
---
Consulta pilot_status del MCP planner. Distingue por capacidad: implementada, verificada por contrato, verificada con proveedor real, certificada, pendiente o bloqueada — nunca colapses esos niveles en un "funciona". No consultes bases de datos activas, secretos ni configuración global. No confundas el plugin con el servicio anterior (Control Center).