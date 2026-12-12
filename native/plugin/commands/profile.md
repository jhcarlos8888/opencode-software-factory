---
description: Perfiles de rendimiento de modelos (plantillas editables; activación solo por CLI humana).
allowed-tools: mcp__plugin_factory_ledger__get_model_config
---

# Perfiles de modelos

Los perfiles (económico, equilibrado, máxima calidad, personalizado) son PLANTILLAS EDITABLES exportadas por `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py export` (campo `profiles`); nunca se aplican automáticamente y no sobrescriben preferencias importadas.

1. Muestra las asignaciones vigentes (`get_model_config`) y explica que el perfil actual vigente ES la configuración efectiva.
2. Si el usuario quiere un perfil: prepárale el JSON de importación con las asignaciones correspondientes (editadas de la plantilla — las plantillas se exportan con `assignments` vacío (sin marcadores); rellena cada especialista con un modelId válido de favoritos (la CLI rechaza marcadores `CAMBIAR_*`)) y entrégaselo para `models.py import --apply`.
3. Distingue perfiles de RENDIMIENTO (asignaciones por especialista) de perfiles de PROVEEDOR/conexión (profiles.json del adaptador): cambiar uno no cambia el otro.
