---
description: "Consulta el estado y el contrato del gateway Anthropic local aislado. No lo arranca ni declara compatibilidad real sin upstream verificado."
argument-hint: ""
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__router_status
---

# /factory:gateway — Gateway Anthropic Messages (aislado, loopback)

1. Llama `router_status` y resume: gateway = servidor HTTP en loopback (`runtime/gateway.mjs`) iniciado SOLO por el operador; credenciales de ejecución por invocación (hash en BD, revocables) cuando hay registro; delegación Claude productiva vía `FACTORY_NATIVE_CLAUDE_REAL` + `FACTORY_NATIVE_CLAUDE_GATEWAY_URL` (loopback) + presupuesto ≤ pref (reserva única en el gateway, sin doble reserva).
2. Variables del operador al arrancar el gateway (valores jamás por argumentos del modelo): `FACTORY_GATEWAY_TOKEN`, `FACTORY_GATEWAY_STATE_DIR`, `FACTORY_GATEWAY_REQUIRE_REGISTRY=1`, `FACTORY_GATEWAY_PROVIDERS`, `FACTORY_GATEWAY_UPSTREAM_<P>` (base por proveedor), `FACTORY_GATEWAY_PROTOCOL_<P>` (`anthropic|openai`), `FACTORY_GATEWAY_KEYENV_<P>` (NOMBRE de la env con la clave, p. ej. `OPENROUTER_API_KEY` desde `~/.config/software-factory/secrets/providers.env`), `FACTORY_GATEWAY_MODELS` (ids exactos permitidos), `FACTORY_GATEWAY_FALLBACKS`, `FACTORY_GATEWAY_PORT`. Jamás lo arranques tú ni modifiques `~/.claude/settings.json`.
3. Arranque recomendado del operador: `scripts/factory-claude.sh gateway start|stop|status` (token local 0600 en el estado, jamás impreso) o `scripts/run-factory-gateway.sh`, cuya carga de `providers.env` es estricta por datos — jamás `source`/eval: propiedad, modo 600, sin symlinks, lista cerrada y solo proveedores habilitados; `FACTORY_PROVIDER_KEY_APMIX` nunca se inyecta; `FACTORY_GATEWAY_DRY_RUN=1` solo lista nombres.
4. Estado unificado: `router_status` y `GET /healthz` reportan `stateDir`/`stateSource`/`dbPath` del resolver único (misma SQLite que ledger/MCP/delegador). Los tokens de caché estilo Anthropic cuentan en el presupuesto acumulado; sin uso reportado jamás se inventa 0/0 (`settled_unknown`).
5. Estado honesto: verificado por contrato y contra upstream sintético (streaming SSE, herramientas, failover pre-respuesta, cooldown 429, errores con extracto upstream) y con inferencia real acotada contra OpenRouter `meta/muse-ember-1.1:free` (precio 0 verificado en vivo; ver docs/claude-native-factory/13-…md y 16-mision-iii.md). Groq sigue deshabilitado (TPM/ITPM y herramientas vía OpenCode incompatibles); NVIDIA no habilitado. Certificación integral no declarada (componentes B y C pendientes).
