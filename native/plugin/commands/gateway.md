---
description: "Consulta el estado y el contrato del gateway Anthropic local aislado. No lo arranca ni declara compatibilidad real sin upstream verificado."
argument-hint: ""
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__router_status
---

# /factory:gateway — Gateway Anthropic Messages (aislado, fase 2)

1. Llama `router_status` y resume: gateway = servidor HTTP mínimo en loopback (`runtime/gateway.mjs`) con autenticación Bearer del operador, upstream único autorizado por entorno y lista cerrada de modelos; prefijos `opencode/` denegados por defecto (OpenCode Free no es upstream de Claude Code).
2. El arranque es del OPERADOR en su terminal (env: `FACTORY_GATEWAY_TOKEN`, `FACTORY_GATEWAY_UPSTREAM_BASE`, `FACTORY_GATEWAY_UPSTREAM_KEY_ENV`, `FACTORY_GATEWAY_MODELS`, `FACTORY_GATEWAY_PORT`); jamás lo arranques tú ni modifiques `~/.claude/settings.json`.
3. Estado honesto: verificado por contrato contra upstream local falso (tool_use/tool_result tipados sin inventar llamadas, streaming SSE, errores 429/401, cancelación por desconexión). Ningún proveedor real verificado en esta fase: no afirmes compatibilidad real.
