---
description: Catálogo y configuración de modelos por especialista (solo consulta; cambios por CLI humana).
allowed-tools:
  - mcp__plugin_factory_ledger__get_model_config
  - mcp__plugin_factory_filesystem__*
---

# Modelos de la fábrica

Llama a `get_model_config` del ledger y presenta:

1. **Asignaciones por especialista** (motor/modelo/permiso/estado) y el **modelo efectivo** de cada uno: delegación OpenCode usa exactamente el asignado; especialistas claude muestran "adaptador productivo pendiente; subagentes nativos heredan el modelo de la sesión" — no afirmes que un subagente nativo corre un modelo concreto si el harness lo hereda.
2. **Favoritos** registrados.
3. **Canal de administración**: los cambios SOLO se aplican con la CLI humana `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py` (export / import --apply / revert / migrate-from-original / catalog). Tú (el usuario) la ejecutas en tu terminal; ni este comando ni ninguna herramienta MCP modifican la configuración.

Si el usuario pide cambiar modelos: prepara el JSON de importación y muéstraselo, indicando que él debe ejecutar `models.py import --file ...` + `--apply --expect-hash <hash> --expect-proposal-hash <proposalHash>` para aplicarlo de forma transaccional (con respaldo y reversión). Nunca marques cambios como aplicados sin su confirmación por ese canal.
