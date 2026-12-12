---
description: Diagnóstico real del piloto: capacidades, bloqueos y estado de los servidores de la fábrica.
allowed-tools:
  - mcp__plugin_factory_planner__pilot_status
  - mcp__plugin_factory_ledger__ledger_status
  - mcp__plugin_factory_delegate__delegate_status
  - mcp__plugin_factory_router__router_status
  - mcp__plugin_factory_audit__audit_status
---

# Doctor del piloto nativo

Llama en orden a `pilot_status` (planner), `ledger_status` (ledger), `delegate_status` (delegate), `router_status` (FAMR) y `audit_status` (audit) y presenta un diagnóstico honesto:

1. **Disponible**: capacidades reportadas como activas por cada servidor.
2. **Pendiente**: capacidades declaradas pendientes, con la fase correspondiente.
3. **Bloqueos reales**: p.ej. ejecución de motores sin flag/autorización de presupuesto, perfil con motor auxiliar deshabilitado, binario OpenCode ausente.
4. **Estado aislado**: directorio de estado del ledger y BD aislada del motor auxiliar (rutas, nunca contenidos). Nota Misión III: gateway, ledger, delegador, router y auditor comparten **una** SQLite vía el resolver único de estado (`FACTORY_NATIVE_STATE_DIR` > `FACTORY_GATEWAY_STATE_DIR` > `FACTORY_STATE_DIR`); `router_status`/`healthz` exponen `stateDir`/`stateSource`/`dbPath`. Desde terminal, `scripts/factory-claude.sh doctor` resume la misma salud sin inferencia.

No simules salud: si una llamada falla, reporta el fallo exacto. No consultes bases de datos activas, secretos ni configuración global del usuario.
