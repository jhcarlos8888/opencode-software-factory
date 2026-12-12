---
description: Catálogo y configuración de modelos por especialista (solo consulta; cambios por CLI humana).
allowed-tools:
  - mcp__plugin_factory_ledger__get_model_config
  - mcp__plugin_factory_filesystem__*
---

# Modelos de la fábrica

Llama a `get_model_config` del ledger y presenta:

1. **Asignaciones por especialista** (motor/modelo/permiso/estado) y el **modelo efectivo** de cada uno: la delegación OpenCode usa exactamente el asignado; la delegación Claude usa el modelo efectivo FAMR (asignado o contingencia **autorizada** en el registro) vía gateway cuando el operador activó los gates; los **subagentes nativos** heredan el modelo de la sesión de Claude Code — no afirmes que un subagente nativo corre un modelo concreto si el harness lo hereda.
2. **Favoritos** registrados.
3. **Perfiles de evaluación**: el perfil `economic` (OpenRouter Ember gratuito para especialistas compatibles; implementer excluido por rol de escritura) es de **solo evaluación, no productivo** — no afirmes que esté aplicado salvo que el operador lo haya aplicado por el canal humano de perfiles sobre esta misma configuración. Las asignaciones canónicas preservadas son las del Control Center original (claude `glm-5.3` para architect/reviewer/cloud-arbiter; opencode-go `deepseek-v4.1-flash` para el resto).
3. **Canal de administración**: los cambios SOLO se aplican con la CLI humana `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py` (export / import --apply / revert / migrate-from-original / catalog / validate / discover / provider-connect / provider-revoke / quota-view / decisions-view / sandbox-grant / gateway tokens / recover-model; lista completa con `--help`). Tú (el usuario) la ejecutas en tu terminal; ni este comando ni ninguna herramienta MCP modifican la configuración.

Si el usuario pide cambiar modelos: prepara el JSON de importación y muéstraselo, indicando que él debe ejecutar `models.py import --file ...` + `--apply --expect-hash <hash> --expect-proposal-hash <proposalHash>` para aplicarlo de forma transaccional (con respaldo y reversión). Nunca marques cambios como aplicados sin su confirmación por ese canal.
