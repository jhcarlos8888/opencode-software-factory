---
description: Catálogo y configuración de modelos por especialista (solo consulta; cambios por CLI humana).
allowed-tools:
  - mcp__plugin_factory_router__catalog_health
  - mcp__plugin_factory_router__catalog_refresh
  - mcp__plugin_factory_router__route_select
  - mcp__plugin_factory_ledger__get_model_config
  - mcp__plugin_factory_filesystem__*
---

# Modelos de la fábrica

Llama a `get_model_config` del ledger y presenta:

1. **Asignaciones persistidas** por especialista, motor, permiso y estado. Distingue asignación canónica, overlay del perfil por proyecto, candidato del router y modelo realmente observado en el ledger. Ambos ejecutores pueden utilizar contingencias autorizadas del mismo motor. Los subagentes nativos que usan `model: inherit` heredan el coordinador: no inventes el modelo observado.
2. **Favoritos** y perfiles de la configuración real. No deduzcas la activación de un perfil de una plantilla; consulta el estado del proyecto con los mecanismos existentes.
3. **Canal de administración**: cambios permanentes solo mediante la CLI humana `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py` (export/import/revert; `--help` para el resto). Ninguna consulta de catálogo cambia permisos ni asignaciones.

Si el usuario pide cambiar modelos: prepara el JSON de importación y muéstraselo, indicando que él debe ejecutar `models.py import --file ...` + `--apply --expect-hash <hash> --expect-proposal-hash <proposalHash>` para aplicarlo de forma transaccional (con respaldo y reversión). Nunca marques cambios como aplicados sin su confirmación por ese canal.

## Salud y reemplazos

- Consulta `catalog_health` junto a la configuración. Para listar un proveedor concreto, usa `catalog_health` con `provider`. Si el usuario solicita `refresh`, usa `catalog_refresh` (consulta catálogos, no inferencia; aprobación del auditor).
- Presenta proveedor, ID exacto, fuente, vigencia, referencias afectadas y precio observado. No confundas presencia con cuota/herramientas disponibles. No equipares `muse-ember-1.1`, `muse-ember-1.1-free` y `meta/muse-ember-1.1:free`.
- Para un especialista afectado, consulta `route_select` con `diagnostic:true` y `requiredCapabilities:{"tools":true}`, su motor vigente y un identificador de diagnóstico. Explica los candidatos autorizados y las exclusiones. Si ninguno resulta elegible, ofrece solo candidatos declarados pendientes de verificación y aprobación, no los declares listos.
- La ausencia en el CLI es un aviso (puede ser un catálogo parcial). Una observación pública fresca de OpenRouter puede excluir temporalmente una ruta ausente o de precio incompatible; no se elimina el registro histórico.
- Para cambios permanentes sigue el canal humano existente. Nunca activar una variante de pago, cambiar de motor ni certificar herramientas por similitud del nombre.
