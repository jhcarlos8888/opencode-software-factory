---
description: "Consulta el registro FAMR de proveedores (catálogo declarado vs autorizado) y prepara su autorización por CLI humana. Solo lectura/preparación; nunca aplica."
argument-hint: "[proveedor]"
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__catalog_health mcp__plugin_factory_router__router_status mcp__plugin_factory_router__router_prefs_get mcp__plugin_factory_router__discover_catalog mcp__plugin_factory_ledger__get_model_config
---

# /factory:providers — Registro de proveedores FAMR

1. Llama `router_status` y `get_model_config`. Distingue SIEMPRE: modelo en catálogo declarado (descubierto vía `opencode models`), favorito, asignado, efectivo — y proveedor AUTORIZADO (enabled + connectionRef registrada por humano). Una entrada de catálogo NO demuestra disponibilidad, cuota ni gratuidad.
2. Para refrescar el catálogo declarado, `discover_catalog` (sin --refresh de inferencia; solo ejecuta `opencode models`) registra proveedores DEShabilitados: no los presentes como usables.
3. Si el usuario quiere autorizar un proveedor: prepara el JSON con `providers[]`/`models[]` (costClass honesto: `unknown` si no se conoce el precio; connectionRef SOLO referencia tipo `env:NOMBRE`, jamás el secreto) y entrégalo para `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/models.py import --apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>`.
4. OPENCODE_FREE no se reenruta a Claude Code eludiendo restricciones del proveedor; ningún cambio de proveedor implica cambio silencioso de motor.

Consulta también `catalog_health`: presenta alertas de identificadores ausentes, precios incompatibles y observaciones vencidas. Indica `factory-claude models refresh` si falta evidencia fresca.
