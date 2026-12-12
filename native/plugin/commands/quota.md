---
description: "Consulta cuotas conocidas/desconocidas/agotadas y cooldowns FAMR. Registra intentos controlados solo con aprobación; nunca reejecuta efectos."
argument-hint: "[proveedor]"
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__router_status mcp__plugin_factory_router__router_decisions
---

# /factory:quota — Cuotas y cooldowns

1. Llama `router_status`. Reporta por proveedor/modelo: quotaKind (`known|unknown|exhausted`), status y cooldown_until vigente.
2. `unknown` significa DESCONOCIDA: jamás la contabilices como disponible ni como consumo cero. Con presupuesto, el Router excluye coste desconocido.
3. Errores tipificados que alimentan circuit-breaker/cooldown (429+Retry-After, 401, 403, 404, 5xx, timeout, cancelación, promo vencida, cambio de precio) se registran con `route_record_attempt` (ask del auditor) a partir de respuestas CONTROLADAS; nunca reejecutes automáticamente una operación con efectos sobre archivos/herramientas.
4. La recuperación tras cooldown vencido usa `route_recover`; reactivar un modelo `disabled` exige decisión humana razonada.
