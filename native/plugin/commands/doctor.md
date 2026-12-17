---
description: Diagnóstico real del piloto: capacidades, bloqueos y estado de los servidores de la fábrica.
allowed-tools:
  - mcp__plugin_factory_router__catalog_health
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

**MCP externos (paridad):** el manifiesto del plugin declara además `context7` (documentación de librerías, ~1.5k tokens de esquemas) y `playwright` (navegador aislado, ~4.6k; versión fijada `@playwright/mcp@0.0.78`). Si alguno no conecta, repórtalo como servidor caído (revisa el binario de Chromium del doctor en terminal: `scripts/factory-claude.sh doctor`). **REA-lite sí forma parte de los 9 MCP base** (`rea_lite`, sandbox bwrap activo por defecto; su coste de esquemas se asume solo cuando el plugin está cargado): `JAVA_HOME` y `GHIDRA_INSTALL_DIR` se heredan de TU entorno (exportadas antes de lanzar `claude`) — jamás rutas fijas de otra máquina. Su disponibilidad real se comprueba con el doctor en terminal (`factory-claude doctor`) y con las llamadas fallidas-no-inventadas del propio servidor.

Consulta también `catalog_health`: presenta alertas de identificadores ausentes, precios incompatibles y observaciones vencidas. Indica `factory-claude models refresh` si falta evidencia fresca.
