# FAMR — Factory Adaptive Model Router (fase 2: endurecimiento e integración)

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

## Correcciones fase 2 (A)
Coste desconocido excluido SIEMPRE; clases subscription/free/known/unknown con `eligibility.priceVerifiedAt` exigido por operador para free/subscription y `toolsVerified` si se exigen herramientas. Requisitos = unión más restrictiva pref∪solicitud (conflicto ⇒ insatisfacible). `preferredEngine` persistido manda; `allowProviderChange=false` ancla proveedor. Ranking por defecto provider-first (cadena→preferencias); `agent-preferred-first` solo persistido. Reserva transaccional `router_budget_reservations` (BEGIN IMMEDIATE, suma preventiva, liquidación vinculada). Telemetría solo con decisionId+executorSessionId presentes en `execution_agents` con el modelo seleccionado (la palabra del modelo quedó rechazada en test). Cooldowns por alcance model/provider/account/connection (cuota agotada ⇒ proveedor). `route_recover` solo expiraciones; `disabled` se reactiva SOLO con `models.py recover-model --reason` (canal humano, auditado en `router_attempts`).

## Integración (B), adaptador Claude (C), gateway (D)
- `router-guard.mts` compartido: delegate y audit verifican la pref persistida contra la asignación del snapshot antes de ejecutar (sin pref ⇒ no-op histórico), registran decisión en delegate y reservan/liquidan presupuesto con telemetría propia (`test_famr_delegate_guard`).
- `claude-adapter.mts`: interfaz `runClaudeNative` sin RuntimeState; sin queryFn ni SDK ⇒ `claude_engine_not_implemented_productively`; cableado en el invoker de auditoría. Verificado por contrato con queryFn falsa (identidad, read-only tools, cancelación, consumo, sesión, eventos) — NO es certificación real ni prueba con proveedor.
- `gateway.mts`: mínimo aislado loopback+Bearer, upstream único por env, allowlist cerrada, denegación `opencode/` por defecto, traducción tipada (tool_use/tool_result sin inventar, huérfanos rechazados), streaming SSE de una sola petición, 429+Retry-After propagado, cancelación por desconexión. Verificado contra upstream local falso (`test_famr_gateway_and_claude_adapter`); ningún proveedor real ejercido.

## Estado verificado
27/27 tests, validate --strict ×2, npm run verify exit 0. Pendiente: benchmarks reales, proveedores reales/gateway productivo, adaptador Claude con SDK+proveedor reales, grants, bwrap, certificación.

## Fase 3 (núcleo compartido, guardia fail-closed, SDK empaquetado, gateway multiproveedor)
- **Núcleo único** `native/runtime/router-select.mts` (`evaluateEligibility`/`mergeCaps`/`rankModels`): selector MCP, guardia de delegate/audit y gateway comparten la MISMA elegibilidad; un candidato bloqueado jamás es ejecutable por ningún adaptador. `router.mts` se refactorizó a ese núcleo.
- **Guardia fail-closed (A1)**: error de BD/esquema/corrupción ⇒ bloqueado; sin registro FAMR solo pasa con `FACTORY_ROUTER_ALLOW_LEGACY=1` explícito del operador. Delegate comprueba el resultado de `routerReserve` con el límite del pref ANTES de invocar (reserva rechazada ⇒ proveedor jamás invocado; verificado con marcador). Reservas acumulativas: `reserved`+`settled_unknown` conservan su máximo; `settled` suma consumo real.
- **Adaptador Claude (B)**: import estático del SDK empaquetado por alias esbuild a la dependencia fijada del lockfile (`control-center/node_modules/.../sdk.mjs`); el artefacto instalado resuelve sin rutas del checkout (probe `{probe:true}`→`sdkResolved:true` verificado incluso copiando `claude-adapter.mjs` fuera del repo). Distingue `requestedModelId`/`observedModelId` (null si no observado), `authorizedTools`≠`toolsUsed`, usage con nulls + `usageKnown`; `AbortController` interno conectado a la señal del llamador y a las opciones del SDK. Audit rechaza identidad observada ≠ solicitada (`claude_identity_mismatch`, verificado: run incompleto sin consumir turno). Sigue BLOQUEADO el ejercicio contra proveedor real.
- **Gateway multiproveedor (D)**: proveedores/upstreams cerrados por env por proveedor (`FACTORY_GATEWAY_UPSTREAM_<P>`, `..._KEYENV_<P>` solo nombre, `..._PROTOCOL_<P>`), `redirect:"error"`, timeouts y concurrencia tope, denegación `opencode/` por defecto; registro+reserva+decisiones en BD si `FACTORY_GATEWAY_STATE_DIR` (fail-closed con `REQUIRE_REGISTRY=1`); failover ≤2 saltos definidos por `FACTORY_GATEWAY_FALLBACKS` SOLO antes de emitir respuesta (jamás a mitad de stream); 429 ⇒ cooldown de proveedor en BD (cuota compartida: la segunda petición ni golpea el proveedor caído). Verificado con dos upstreams falsos locales.
- **CLI humana ampliada** (`native/models.py`): `discover` (declarado, deshabilitado), `provider-connect`/`provider-revoke` (solo referencia `env:NOMBRE`, jamás secretos), `quota-view`, `decisions-view`, `recover-model`.
- Matriz §G verificada: BD corrupta/ausente sin legacy ⇒ bloqueado; modelo disabled/coste desconocido ⇒ bloqueado; reservas acumulativas bloquean invocación; SDK desde artefacto copiado; identidad observada incorrecta; contingencia entre dos upstreams falsos con cuota compartida. 31/31 tests, validate --strict ×2 PASS, `npm run verify` exit 0. Nada ejercido contra proveedores reales; certificación productiva sigue BLOQUEADA (ver 12).


## Cierre focalizado de seguridad e integración (post-auditoría independiente)

> Esta sección SUSTITUYE cualquier afirmación anterior en contradicción
> (en particular: la decisión del gateway ya NO se sobrescribe con el
> proveedor que respondió; la política del gateway ya NO es fija
> `subscription+free`; audit ya NO contabiliza consumo desconocido como 0).

- **A. Elegibilidad económica/privacidad** (`router-select.mts`): la política
  se aplica a la clase del MODELO (`effectiveModelClass`: known⇒paid,
  free⇒free/local, subscription⇒subscription), no solo a la del proveedor.
  Precios: `priceVerifiedAt` debe ser fecha ISO válida, no futura y ≤90 días;
  `priceExpiresAt` caducado ⇒ bloqueado; coherencia coste/clase
  (free con precio >0 ⇒ `price-incoherent`). Suscripción: solo con
  `quota_kind=known` + `quotaVerifiedAt` fresco + `additionalBillingBlocked=true`.
  Datos: `dataClassification` (public<internal<confidential; =máx(pref,arg);
  las cabeceras del gateway solo endurecen) exige `productionDataAllowed`,
  y en confidencial además `privacyReviewed`+`termsReviewed` y
  `trainsOnData≠true`; `evaluationOnly` bloquea uso interno/confidencial.
  Reproducido y cerrado: precio caducado, modelo de pago bajo free-only y
  timestamp malformado ya devuelven `ok:false`.
- **B. Ejecución unificada**: `audit.mts` ahora sí ejecuta
  `routerGuard`+`routerReserve`+`routerSettle` por turno ANTES de invocar
  (OpenCode y Claude SDK) y también en remediación/revalidación focalizada;
  delegate y gateway usan el mismo núcleo. Orden: política → elegibilidad →
  reserva → ejecución → identidad/consumo observados → liquidación → evidencia.
  Los modos contract-test/simulación siguen separados y jamás certifican.
- **C. Presupuestos**: una sola implementación transaccional
  (`routerReserve`/`routerSettle` del guardia) para delegate, audit y gateway.
  Importes inválidos/negativos/no finitos se rechazan; presupuesto 0 = cero
  (ninguna reserva positiva pasa). Consumo desconocido liquida
  `settled_unknown` conservando el máximo (audit: `turnTokens:null`,
  `unknownUsageTurns`, acumulado conservador en el artefacto de modalidad;
  gateway: cabecera `x-factory-usage-known:false`, jamás usage inventado para
  liberar presupuesto).
- **D. Contingencia por especialista**: el gateway resuelve la pref
  persistida del agente (`x-factory-agent` solo selecciona; el token del
  operador es la frontera) — política, presupuesto, ancla de proveedor,
  `preferredEngine`, capacidades y clasificación salen de la BD. La cadena
  `FACTORY_GATEWAY_FALLBACKS` es solo una restricción adicional: cada
  alternativa se re-evalúa (allowlist, denegados, elegibilidad completa).
- **E. Trazabilidad/cancelación**: la decisión del gateway nace como intento
  (seleccionado nulo) y jamás se sobrescribe; cada intento —incluido el
  exitoso— es una fila `router_attempts` con identidad/usage observados
  (`identityKnown:false` si el upstream no devolvió modelo; en audit la
  identidad ausente rechaza el turno). AbortController por intento:
  cancelación del cliente ⇒ sin fallback ni duplicar efectos; timeout ⇒
  contingencia pre-respuesta; nada de failover tras emitir el stream.
- **F. Instalación**: gateway y ejecutores conservan el aislamiento de
  `FACTORY_STATE_DIR` canónico sin solape con el estado activo (fail-closed
  al arrancar). Grants persistentes y sandbox bwrap siguen BLOQUEADOS
  técnicamente (sin callback humano→hook; ver 08): no se inventan garantías.
- **G. Regresiones**: `test_eligibility_economic_matrix`,
  `test_audit_ineligible_does_not_invoke`,
  `test_remediation_ineligible_does_not_invoke`,
  `test_famr_gateway_budgets_and_fallbacks` (presupuesto acumulativo, cuota
  restablecida, fallbacks fuera de allowlist/contra pref, historial,
  timeout sin duplicar), `test_audit_claude_unknown_usage_and_identity`.
  Suite: 36/36, validate --strict ×2 PASS, `npm run verify` exit 0.
  Sigue sin ejercerse inferencia real; certificación productiva BLOQUEADA.

## §G (cierre de bloqueos de seguridad e integración)

- **§1 Identidad del gateway vinculada a BD**: con registro presente,
  `x-factory-agent`/`x-factory-run-id` dejan de ser autoridad. Se exige
  agente con pref persistida + run existente y activo en `execution_runs` +
  agente en el roster (`execution_agents`) de ese run; sin vínculo ⇒ 403 sin
  tocar ningún upstream. El presupuesto se acumula por el `thread_id`
  resuelto **del run** (no por la cabecera): cambiar el run dentro del mismo
  thread no reinicia el presupuesto. Repro de revisión cerrado: autorizado
  con presupuesto 0 ⇒ 429 sin llamadas; agente inventado ⇒ 403 sin llamadas.
  El coordinador principal es el agente `cloud-arbiter` (pref + roster
  sembrados por el operador); el modo solo-entorno sin BD no cambia.
- **§2 Contingencia efectiva**: delegate, auditoría (principal y
  remediación) y gateway comparten la misma autorización por candidato:
  guardia del núcleo único + reserva ANTES de invocar, en orden de grupo
  Go → OpenCode → gratuitos autorizados → local → suscripción → otros
  (semilla primero en auditoría). En delegate, un fallo **probado antes del
  prompt** libera la reserva (jamás representó consumo) y ejecuta el
  siguiente candidato autorizado, con cooldown persistido ante 429/cuota;
  tras el prompt jamás se repite en otro modelo. El modelo efectivo se
  registra en instrucción/evidencia; el snapshot histórico no se modifica.
  En el gateway la contingencia sigue siendo por intentos independientes
  pre-respuesta (`router_attempts`), con la reserva única de la decisión.
- **§3 Privacidad/fechas**: `parseValidDate` valida calendario real
  (2026-11-31 es inválido); la cuota verificada tiene ventana propia de
  30 días (`QUOTA_MAX_AGE_MS`, `quotaExpiresAt` opcional); para datos
  confidenciales `trainsOnData` debe ser `false` **explícito** (ausente ⇒
  inelegible). Consumo desconocido jamás se liquida como 0: en delegate se
  normaliza a `null` conservador (`usageKnown` en el resultado).
- **§4 Sandbox bwrap progresivo**: `FACTORY_SANDBOX_BWRAP=1` + grant humano
  vigente (archivo escrito SOLO por la CLI humana `models.py
  sandbox-grant/sandbox-revoke/sandbox-grants-view`; ninguna herramienta
  MCP/LLM puede concederlo) envuelve los servidores OpenCode de
  delegate/auditoría: proyecto ro por defecto, solo binds de sistema/proyecto/
  estado aislado, `--die-with-parent`, sin `--unshare-net` en modo servidor
  (loopback con contraseña efímera) y recibos append-only con hash
  encadenado (`sandbox-receipts.jsonl`). Sin bwrap o sin grant ⇒ bloqueado.
  `list_grants` del ledger expone también los grants de sandbox (solo
  lectura). El canal humano→hook de grants persistentes históricos sigue
  sin callback (documentado en 08); el sandbox sí está integrado por grants.
- **§5 Robustez**: el servidor de pruebas del gateway ya no imprime
  `BrokenPipeError` cuando el cliente cancela/recibe timeout (servidor
  silencioso en tests) y el gateway registra `res.on('error')`. `max_tokens`
  sigue siendo una estimación por petición: el control real es la reserva
  acumulada liquidada con el consumo observado (o conservador si es
  desconocido).
- **Regresiones nuevas**: `test_gateway_identity_binding_thread_budget`,
  `test_delegate_contingency_preprompt`,
  `test_famr_privacy_and_date_boundaries`, `test_sandbox_bwrap_grants`
  (bwrap real: lectura sí, escritura denegada, secreto fuera de binds
  invisible, revocación bloquea). Suite: 40/40, validate --strict ×2 PASS,
  `npm run verify` PASS. Sin inferencia real contra proveedores; la
  certificación productiva sigue BLOQUEADA para ChatGPT/usuario.

## Correcciones finales de fronteras de seguridad (§1–§3)

- **§1 Sandbox**: el estado administrativo autoritativo (SQLite, grants,
  políticas, presupuestos, recibos) ya NO se enlaza al proceso aislado: el
  único bind escribible es la raíz ejecutora efímera por invocación
  (`<estado>/.sandbox-runs/<grant>/<uuid>/`, HOME/XDG migrados ahí). El
  entorno es una lista explícita (`--clearenv` + HOME/XDG/TMPDIR,
  LANG/LC_ALL/TZ si existen, PATH del sandbox y las claves extra declaradas
  por el llamador); jamás se hereda `process.env` completo. Un grant con
  `network=none` **fuerza** `--unshare-net` y es incompatible con el modo
  servidor: se bloquea explícitamente. `network=loopback-only` **no es
  aislamiento de red** (el proceso conserva reachability del host; solo se
  garantiza bind 127.0.0.1 con contraseña efímera) y los recibos lo registran
  con honestidad (`network`, `unshareNet`, `envKeys`).
- **§2 Credenciales de ejecución del gateway**: el token global ya no
  acredita identidad con registro presente. El operador emite por CLI humana
  (`models.py gateway-issue-token --agent --run [--ttl-minutes]`) una
  credencial `fgw_…` vinculada a agente+run+thread (en BD solo su SHA-256);
  `gateway-revoke-token`/`gateway-tokens-view` la administran. El gateway la
  acepta en `Authorization: Bearer` o `x-api-key` (compatible con Claude
  Code: la sesión del coordinador `cloud-arbiter` recibe SU credencial como
  `ANTHROPIC_API_KEY` de esa sesión; cada especialista, la suya). Las
  cabeceras `x-factory-agent/run` solo pueden coincidir con el vínculo: una
  credencial de un especialista jamás puede seleccionar a otro (403), y el
  thread de la credencial debe coincidir con el del run. Revocada/caducada ⇒
  401 sin upstream. El token global solo vale en modo env-only sin BD.
- **§3 Efectos ambiguos**: máquina de estados del envío en delegate
  (`not-sent → sending → sent | rejected | unknown`), marcada **antes** de
  transmitir el prompt. Solo `not-sent` (fallo previo a la transmisión) o
  `rejected` (respuesta HTTP 4xx inequívoca) habilitan fallback con
  liberación de reserva; `unknown` (respuesta perdida, timeout, corte tras
  enviar) jamás reintenta en otro modelo y liquida `settled_unknown`
  (el presupuesto de un resultado desconocido nunca se libera). Auditoría y
  remediación marcan el mismo estado antes del POST (su liquidación ya era
  conservadora). En el gateway, `ECONNREFUSED/ENOTFOUND/EAI_AGAIN` (sin
  conexión, certeza de no-envío) sí permite fallback; timeout/corte tras
  enviar ⇒ 504 sin fallback, intento `timeout-unknown` y
  `settled_unknown`.
- **Regresiones**: `test_gateway_identity_binding_thread_budget`
  (credenciales, suplantación bloqueada, CLI emite/usa/revoca extremo a
  extremo), `test_sandbox_bwrap_grants` (network=none bloqueado + spec
  unshare-net, grants del host intactos tras intento de escritura, entorno
  sin el token del padre, escritura solo en raíz ejecutora),
  `test_delegate_prompt_drop_unknown_no_fallback`,
  `test_audit_prompt_drop_unknown`, G15 actualizado (504 sin duplicar
  inferencia). Suite: 42/42. Sigue sin inferencia real; certificación
  productiva BLOQUEADA para ChatGPT/usuario.

## Aceptación del gateway: respuesta completa y streaming

- El plazo de cada petición cubre también la lectura del cuerpo y del stream,
  no solo la recepción de cabeceras. Una respuesta interrumpida o incompleta
  se registra y liquida conservadoramente, sin reenvío a otro proveedor.
- El stream Anthropic conserva la identidad de message_start y acumula
  usage de message_start/message_delta; no depende de los últimos bytes.
  Se exige message_stop. La traducción OpenAI exige finish_reason y rechaza
  argumentos de herramientas inválidos; cierra el bloque de texto antes
  de emitir los bloques de herramienta.
- Los errores HTTP ambiguos (incluidos 5xx) no habilitan contingencia.
  Los rechazos explícitos 401/403/404/429 mantienen el tratamiento de
  contingencia autorizado. Se transmite el límite max_tokens efectivo al
  proveedor, incluso si el cliente omitió ese campo.
- Evidencia: regresión de stream largo, timeout posterior a cabeceras,
  503 sin duplicar y stream parcial. Suite nativa 43/43, validaciones
  estrictas del plugin y marketplace PASS.
- Cliente Claude Code 2.1.346 real, sandbox de proyecto sintético,
  proveedor de contrato local: dos llamadas streaming, Read ejecutado,
  tool_result recibido por el proveedor y respuesta final exacta.
  Ambas reservas liquidadas con identidad y consumo observados.
- La prueba externa OpenRouter/Ember Free anterior obtuvo HTTP 200,
  identidad exacta y uso observado (13 de entrada, 64 de salida), pero
  no devolvió exactamente OK con ese límite de salida. No se considera
  aprobada la prueba funcional externa. La conexión directa de Claude
  Code con OpenRouter sí superó lectura, edición, Bash y MCP; no equivale
  a certificación extremo a extremo a través de FAMR.
- Pendientes: prueba real de Claude Code mediante FAMR, presupuesto
  preventivo integral de entrada y salida, contingencia real autorizada
  y certificación productiva. No se modifican perfiles activos.

## Reserva preventiva de entrada y salida del gateway

- La reserva transaccional incluye el máximo de salida y una estimación
  local de entrada (bytes UTF-8 de la solicitud JSON completa + 128).
  El snapshot registra método, estimación, límite de salida y total.
  Es una aproximación conservadora, no un tokenizer oficial ni una
  garantía de límite exacto de coste; la liquidación usa consumo observado.
- Un prompt grande con una salida pequeña no puede omitir esta estimación.
  Las preferencias de presupuesto, privacidad y clasificación inválidas
  se rechazan antes de invocar. La clasificación HTTP solo admite valores
  propios del catálogo (public/internal/confidential).
- Una liquidación ausente, incompleta, negativa o no entera no se considera
  consumo cero: la guardia conserva la reserva original como desconocida.
- Regresiones locales: prompt grande bloqueado, clasificación inválida
  rechazada, reserva de entrada + salida observable, consumo histórico
  corrupto conservador y presupuesto persistido inválido denegado.
  Suite nativa 43/43; plugin y marketplace estrictos PASS.
- La estimación preventiva no sustituye cuotas reales ni límites del
  proveedor. La aceptación externa y el despliegue siguen pendientes.

## Aceptación del plugin completo y candidatos Groq

### Evidencia del contrato integrado (2026-12-12, código 4951652)

- Claude Code 2.1.346 cargó el plugin empaquetado con --plugin-dir en un
  proyecto sintético y HOME aislado. Los seis MCP conectaron y completaron
  una operación cada uno: filesystem/read_file, planner/plan_task,
  ledger/ledger_status, delegate/delegate_status, audit/audit_status y
  router/router_status.
- Siete solicitudes streaming mediante el gateway con upstream sintético
  local, siete liquidaciones de presupuesto, seis recibos PostToolUse y
  respuesta final exacta. No hubo inferencia externa en esta prueba.
- No equivale a ejecutar una delegación, auditoría o remediación real;
  esas capacidades y la contingencia externa siguen pendientes.

### Groq: conjunto inicial de candidatos

El operador informa que solamente estos tres modelos le responden en su
entorno. Esto es evidencia reportada, no una verificación independiente
de disponibilidad universal, cuota, herramientas ni condiciones de uso:

| ID exacto FAMR | Uso candidato |
| --- | --- |
| groq/openai/gpt-oss-120b | razonamiento, arquitectura y revisión |
| groq/openai/gpt-oss-20b | QA sencillo y contingencia |
| groq/qwen/qwen3.8-27b | implementación |

La consulta directa del catálogo desde el entorno de aceptación devolvió
HTTP 403 anteriormente. No se activa ningún modelo por esta evidencia
reportada, ni se extrapola una cuota gratuita. Mantener los demás modelos
Groq fuera de la selección automática hasta verificar acceso, precio,
condiciones y capacidades. El ranking por especialista requiere benchmark
comparable; no se alteran preferencias activas.

## Integridad del cierre de rondas y procedencia del ledger

- El cierre succeeded requiere que todos los agentes de la ronda tengan
  estado succeeded registrado. Comprobación y cierre bajo una misma
  transacción SQLite. Una ronda incompleta todavía puede cerrarse failed.
- record_run_evidence usa el tipo fijo declared-evidence; el tipo solicitado
  por el modelo se conserva como texto, nunca como clase de evento del
  runtime. Rechaza referencias a agentRunId ajenos a la ronda. get_run y
  get_usage también reconocen el prefijo declarado de registros anteriores.
- Pruebas dirigidas: imposibilidad de cerrar agentes pendientes como éxito,
  evidencia declarada con nombres de eventos reservados, compatibilidad
  histórica, orquestación adaptativa con delegaciones de contrato y
  certificador que rechaza simulaciones y reetiquetados. No se afirma
  ejecución productiva ni se cambia ninguna asignación activa.
- Siguiente frontera: delegación de especialistas Claude mediante el
  adaptador nativo y registro FAMR, con identidad, permisos y presupuesto
  vinculados. delegate.mjs aún rechaza especialistas Claude en esa ruta;
  los ensayos del gateway y del adaptador no certifican esa integración.

## Delegación Claude: integración de contrato

- run_delegation ya dispone de ruta separada para especialistas Claude
  del snapshot inmutable, activable exclusivamente por el operador con
  FACTORY_NATIVE_CLAUDE_CONTRACT=1, FACTORY_NATIVE_CLAUDE_QUERY_MODULE
  (módulo de prueba confiable) y FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS.
  Sin estos gates la ruta sigue bloqueada; no se permite inferencia externa.
- Exige proyecto coincidente, registro FAMR no legacy, política persistida,
  reserva por thread y especialista, y reclama atómicamente el agente queued.
  Ejecuta el adaptador empaquetado como proceso hijo con entorno explícito,
  HOME/XDG de scratch, tiempo y tamaño de respuesta limitados.
- Valida identidad exacta, sesión, herramientas read-only y consumo conocido;
  ante incertidumbre conserva la reserva. No reintenta el agente fallido.
  Toda ejecución de esta ruta se etiqueta contract-test, nunca productiva.
- El módulo de contrato es código local confiado por el operador, no un
  sandbox de seguridad para código no confiable. La prueba no usa claves
  ni SDK externo. La ruta productiva requiere aislamiento efectivo,
  credencial de gateway vinculada al run/agente/thread y presupuesto.
- Regresión: flag ausente, delegación exitosa, duplicados, identidad errónea,
  consumo desconocido, presupuesto cero y cierre falso bloqueado.
