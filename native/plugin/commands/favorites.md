---
description: Favoritos de modelos de la fábrica (consulta) y preparación de cambios.
allowed-tools: mcp__plugin_factory_router__catalog_health mcp__plugin_factory_ledger__get_model_config
---

# Favoritos de modelos

Llama a `get_model_config` y presenta la lista de favoritos (motor/proveedor/modelo/nivel).

- **Cambios**: exclusivamente por la CLI humana `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py export/import/revert`. Si el usuario quiere añadir o quitar favoritos, prepara el JSON con el campo `favorites` y entrégaselo para que él aplique `models.py import --apply` (transaccional, con respaldo y reversión). No apliques ni simules aplicar cambios desde aquí.
- Distingue: modelo disponible (catálogo declarado), favorito (preferencia guardada), asignado (por especialista) y efectivo (lo que realmente ejecutará cada ruta).

Antes de proponer cambios consulta `catalog_health`. Distingue modelos observados, candidatos autorizados y modelos aún no verificados. No borres favoritos ni reasignes especialistas automáticamente.
