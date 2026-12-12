# FAMR — Factory Adaptive Model Router (fundamentos, fase 1)

Router determinista de modelos/proveedores. Claude Code sigue siendo coordinador; OpenCode, motor auxiliar. El router selecciona y registra; NO ejecuta inferencia y NO cambia configuración (eso es solo la CLI humana empaquetada `${CLAUDE_PLUGIN_ROOT}/scripts/models.py`, con `--expect-hash` de estado **y** `--expect-proposal-hash` del contenido exacto revisado).

## Modelo de identidad (sin credenciales jamás)
- **Harness**: `claude` | `opencode` (quién ejecuta).
- **Proveedor**: `router_providers` (kind `subscription|free|local|other`, privacy `local|cloud`, `connection_ref` = solo referencia tipo `env:NOMBRE`/`local:…`, jamás el secreto; `enabled` solo tras autorización humana).
- **Modelo exacto**: `router_models.exact_id` = `proveedor/[vendor/]modelo[:variante]` (p. ej. `openrouter/meta/muse-ember-1.1:free`, `groq/openai/gpt-oss-120b`, `nvidia/z-ai/glm-5.3-flash`); capacidades declaradas, clase de coste (`free|known|unknown`), cuota (`known|unknown|exhausted`), estado (`active|cooldown|disabled`) y `cooldown_until`.
- **Proveedor de inferencia efectivo**: el `provider_id` del modelo seleccionado; si un intermediario/gateway existiera, debe registrarse como proveedor distinto (no implementado).
- **Preferencias por especialista** (`router_agent_prefs`, los 7): motor preferido, `preferredModels` ordenados, `minCapabilities`, presupuesto (`maxTokensPerRun`), `privacyRequired`, política de proveedor (`subscription-only|subscription+free|free-only|local-only|custom`), `allowProviderChange`, `allowEngineChange` (defecto `false`).
- **Identidad observada**: solo telemetría del adaptador ejecutor; el router nunca afirma el modelo usado, solo el seleccionado.

## Algoritmo determinista (`route_select`, sin LLM)
1. Especialista + harness + requisitos (capacidades/presupuesto/privacidad de los args o del pref). 2. Política de proveedor (cadena por defecto: suscripción → free → local → otros; OpenCode Free NO se reenruta a Claude). 3. Filtros: harness compatible o `any`, proveedor autorizado (enabled+connectionRef), política, privacidad, no `disabled`, sin cooldown vigente, cuota no agotada, coste conocido si hay presupuesto, capacidades mínimas. 4. Ranking estable: orden en `preferredModels`, índice en la cadena, `providerId`, `exactId`. 5. Presupuesto del pref excedido ⇒ `blocked`. 6. Sin candidato: si `allowEngineChange=false` ⇒ `blocked` (fallback de motor no autorizado); si `true`, se evalúa el otro harness marcando `engineFallback`. 7. Persiste decisión+snapshot (`router_decisions`) siempre, también en `blocked`. Cuota `unknown` se permite pero jamás se asume disponible; coste `unknown` con presupuesto se excluye.

## Fallos, circuit-breaker y recuperación (`route_record_attempt`/`route_recover`)
Tipificados: 429 (+Retry-After o 300 s), 401/403/404 y promo gratuita vencida ⇒ `disabled` (reactivación solo manual razonada), 5xx/timeout ⇒ 60 s, cuota agotada ⇒ 3600 s, cambio de precio ⇒ coste `unknown` + cooldown, cancelación ⇒ solo registro. Consumo: si no se aporta, queda `unknown` (jamás 0). Con `sideEffects=true` la respuesta marca `doNotRetry`: el router nunca reejecuta operaciones con efectos. `route_recover` limpia cooldowns vencidos; reenable exige `reason`.

## Descubrimiento
`discover_catalog` parsea la salida de `opencode models` (o fixture inyectado en pruebas) e inserta proveedores deshabilitados sin `connection_ref` y modelos con coste/cuota desconocidos, sin sobrescribir datos curados. Catálogo ≠ disponibilidad ≠ gratuidad ≠ autorización.

## Contratos de adaptadores (preparados, no ejecutados aquí)
- **OpenCode**: selección → `factory:delegate`/`factory:audit` con el exactId validado (proveedor/modelo); sin sustituciones silenciosas.
- **Claude Agent SDK**: BLOQUEADO (`claude_engine_not_implemented_productively`); ver 08.
- **Gateway local Anthropic Messages (DISEÑO, no implementado)**: debería (a) escuchar solo loopback, (b) verificar herramientas/streaming/contexto/cancelación por proveedor antes de declararse compatible, (c) autenticarse con referencias del usuario sin extraer credenciales de OpenCode ni modificar `~/.claude/settings.json` fuera de una instalación explícitamente autorizada, (d) registrar proveedor/modelo efectivos y consumo. Distinto del adaptador SDK: el gateway es frontera de protocolo HTTP; el adaptador es la ruta de ejecución de la fábrica. No instalar proxies globales; no declarar compatibilidad hasta verificarla.

## Comandos
`/factory:providers` (registro/catálogo vs autorizado), `/factory:quota` (cuotas/cooldowns), `/factory:router` (decisión explicada), `/factory:benchmark` (plan; benchmarks reales bloqueados en esta fase). Reutilizan `models|favorites|assign|profile|doctor|usage`.

## Estado verificado
`test_famr_router` (descubrimiento, autorización por CLI con doble hash, selección por preferencias/cadena, 429/cooldown, cuota agotada, 401→disabled, cambio de precio→coste desconocido, privacidad, capacidades, presupuesto, fallback de motor rechazado, recuperación manual razonada, snapshot histórico, CLI empaquetada). Pendiente: integración delegate/audit←router, benchmarks reales, gateway, adaptador Claude, grants, bwrap.
