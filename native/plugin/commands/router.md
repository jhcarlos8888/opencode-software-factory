---
description: "Explica/selecciona rutas FAMR deterministas por especialista (sin LLM) y muestra la decisión/snapshot. No ejecuta inferencia."
argument-hint: "<agente> [harness]"
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__route_select mcp__plugin_factory_router__router_prefs_get mcp__plugin_factory_router__router_decisions mcp__plugin_factory_router__router_status
---

# /factory:router — Enrutador adaptativo (FAMR)

1. Llama `router_prefs_get` (política de proveedor, modelos preferidos/ordenados, capacidades mínimas, presupuesto, privacidad, allowProviderChange/allowEngineChange del especialista) y `route_select`.
2. Explica la cadena aplicada (p. ej. OpenCode: Go → Free → gratuitos autorizados → local; Claude: Go → compatibles autorizados) y las razones de exclusión del snapshot (cooldown, cuota agotada, coste desconocido con presupuesto, privacidad incompatible, harness incompatible, fallback de motor no autorizado).
3. `blocked` es un resultado correcto fail-closed: NO sugieras cambiar de proveedor/motor en silencio ni ejecutar con otro modelo.
4. La ejecución real sigue exigiendo adaptadores autorizados (`factory:delegate`/`factory:audit`); el adaptador productivo Claude y el gateway Anthropic local permanecen pendientes (diseño en docs/11), no los declares implementados.
