---
description: "Explica/selecciona rutas FAMR deterministas por especialista (sin LLM) y muestra la decisión/snapshot. No ejecuta inferencia."
argument-hint: "<agente> [harness]"
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__route_select mcp__plugin_factory_router__router_prefs_get mcp__plugin_factory_router__router_decisions mcp__plugin_factory_router__router_status
---

# /factory:router — Enrutador adaptativo (FAMR)

1. Llama `router_prefs_get` (política de proveedor, modelos preferidos/ordenados, capacidades mínimas, presupuesto, privacidad, allowProviderChange/allowEngineChange del especialista) y `route_select` con `diagnostic:true` y capacidades requeridas (incluidas tools si corresponden).
2. Explica la cadena aplicada (p. ej. OpenCode: Go → Free → gratuitos autorizados → local; Claude: Go → compatibles autorizados) y las razones de exclusión del snapshot (cooldown, cuota agotada, coste desconocido con presupuesto, privacidad incompatible, harness incompatible, fallback de motor no autorizado).
3. `blocked` es un resultado correcto fail-closed: NO sugieras cambiar de proveedor/motor en silencio ni ejecutar con otro modelo.
4. La ejecución real sigue exigiendo gates del operador (`factory:delegate`/`factory:audit` vía gateway FAMR loopback). El gateway y el adaptador Claude están implementados; la elegibilidad real depende del registro (hoy solo OpenRouter gratuito verificado; Groq deshabilitado y NVIDIA no habilitado por términos — ver README §Modelos). No ejecutes inferencia por este comando: `route_select` solo explica la ruta.

Muestra también `snapshot.sessionMode` cuando exista: la modalidad elegida por el operador es un techo adicional sobre las preferencias persistidas. No propongas ampliar ese techo desde una herramienta.
