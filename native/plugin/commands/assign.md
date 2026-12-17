---
description: Prepara un cambio de asignación de modelo por especialista (aplicación solo por CLI humana).
argument-hint: "[especialista y modelo deseado]"
allowed-tools: mcp__plugin_factory_router__catalog_health mcp__plugin_factory_ledger__get_model_config
---

# Asignación de modelos por especialista

1. Llama a `get_model_config` y muestra las asignaciones vigentes.
2. Con la solicitud del usuario ($ARGUMENTS), **prepara** el JSON de importación con las asignaciones deseadas (los siete especialistas o solo los cambiados; el resto del JSON debe incluir las vigentes para evitar omisiones accidentales). Valida formato proveedor/modelo.
3. Entrégalo con la instrucción exacta: el usuario debe ejecutar en su terminal `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py import --state-dir <estado> --file <archivo>` (preview: muestra diff y `configHash`) y luego `... import --apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>` — sin AMBOS hashes la CLI rechaza (concurrencia + propuesta alterada) — transaccional, con respaldo automático y reversión (`models.py revert`).
4. Nunca declares el cambio como aplicado: solo `get_model_config` tras su aplicación confirma el estado real.

Aclara el efecto: las rondas futuras nacen con el snapshot de las asignaciones vigentes en ese momento (identidad histórica inmutable); las rondas ya creadas conservan su asignación original.

Antes de proponer cambios consulta `catalog_health`. Distingue modelos observados, candidatos autorizados y modelos aún no verificados. No borres favoritos ni reasignes especialistas automáticamente.
