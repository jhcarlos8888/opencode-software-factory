# 34 — Cierre de trazabilidad RC8: telemetría, handoffs y ledger (P0) + aceptación Deep única (P1)

Desde `47da8ba`. Sin RC9 ni ASE, sin repetir instalación/matriz, canónico y
Autogestión Back intactos (sha256 del DB canónico `4108b88c1f36f8c4…` idéntico
antes y después de cada corrida). Evidencia preservada (600, sin secretos):
`~/.local/state/factory-gateway/acceptance-deep-8a0f0b0/`.

## P0.1 Telemetría real de OpenCode v2 — RESUELTO

El contrato auténtico del ejecutor instalado (verificado en su BD y por HTTP)
es: cada mensaje assistant lleva `tokens {input,output,reasoning,cache{read,write}}`
y `cost`; la sesión acumula los mismos totales. `session.data.usage` era
siempre `null`. Nuevo extractor compartido `extractOpenCodeTokenUsage`
(`control-center/src/api/orchestration.ts`), reutilizado en `delegate.mts` y
`audit.mts` (incl. revalidación vía el mismo auditor): suma mensajes
assistant deduplicando por id, con fallback al total acumulado de la sesión;
sin evidencia numérica válida devuelve `null` (desconocido jamás estimado;
`settled_unknown` jamás se convierte en `settled` sin telemetría).
La liquidación FAMR conserva además caché read/write. Pruebas: unitarias
5/5 con la forma real (sumas 3908/295/709, caché 6888, dedupe, fallback,
nulos) + piloto E2E `test_telemetry_handoff_ledger_p0` (origen `messages`,
contadores y bloqueo preventivo con telemetría ausente).

## P0.2 Ledger consolidado — RESUELTO

`get_usage` ya no filtra a `observed-controlled`: consolida por modalidad
(real, controlada, simulada, desconocida) desde eventos `usage-tokens` y
reconcilia con `router_budget_reservations` sin doble conteo (las reservas
settled son la proyección del mismo consumo; `unknown`/`settled_unknown`/
abiertas = presupuesto en riesgo, jamás cero). Ámbito de reservas completo:
por runId (OpenCode) y por threadId de tarea (gateway Claude).
**Reservas abiertas investigadas**: eran las dos `route_select` standalone
de la aceptación anterior (decisiones sin turno vinculado). Garantía nueva:
`finish_run`/`cancel_run` cierran toda reserva `reserved` de la ronda como
`settled_unknown` dentro de la transacción de cierre — nunca se borran ni se
liberan. La evidencia histórica queda intacta (los arreglos aplican a
rondas nuevas; el clon de la aceptación anterior no se tocó).

## P0.3 Handoffs auténticos — RESUELTO

El runtime emite el ID (`createHandoffId`) **antes** de pedir su
reproducción al especialista (delegate en rutas OpenCode, Claude real y
contrato; audit con el `handoffId` del orquestador). Al terminar persiste
`handoff-recorded` vía `prepareHandoffOutput`/`createHandoffDescriptor`:
identidad de ronda, emisor→destinatario (siguiente del roster; el árbitro,
terminal, consigo mismo), sesión, modelo solicitado/efectivo, SHA-256,
longitud original, truncamiento explícito y resultado — distinguiendo
`handoff-observed` (texto) de `handoff-recorded` (descriptor) y
`sourceIdentityVerified`/`idAuthor` (agent vs orchestrator). El modelo ya
no inventa IDs: si no reproduce el emitido, el descriptor lo declara
(`sourceIdentityVerified=false`, `idAuthor=orchestrator`).

## P1 Aceptación Deep única — BLOCKED justificado (ronda incompleta)

Una sola ronda (`21ef9ae9…`), proyecto sintético nuevo, estado clonado,
gateway real sobre el clon, activación `economic`, reservas de 60.000,
sin inferencia de pago. El harness ejecutó realmente `unittest`
(`tests-results.json`: ran=3, failures=0, errors=0; defecto del harness:
la lista por-prueba quedó vacía y el tester lo reportó honestamente).

| Especialista | Efectivo | Tokens (in/out, caché read) | Estado |
|---|---|---|---|
| architect (claude) | openrouter/meta/muse-ember-1.1:free | 5652/2653 (gateway) | succeeded |
| build (opencode) | opencode/muse-ember-1.1-free | 3872/316, cache 3316 | succeeded |
| reverse (opencode) | opencode/muse-ember-1.1-free | 3641/267, cache 3316 | succeeded |
| implementer (opencode) | opencode/muse-ember-1.1-free | 964/414, cache 10076 | succeeded |
| tester (opencode) | opencode/muse-ember-1.1-free | 1398/519, cache 10332 | succeeded |
| reviewer (claude) | openrouter/meta/muse-ember-1.1:free | gateway settled 5534/1362 cache 3956 (3 requests) | **failed** (adaptador caído tras liquidar; resultado jamás entregado) |
| cloud-arbiter (claude) | — | — | queued (no ejecutado) |

Cadena de handoffs verificada en vivo: architect→build→reverse→implementer→
tester→reviewer, los cinco entregados con `sourceIdentityVerified=true`.
Conciliación exacta: eventos reales 15527/4169 (caché 30996) + gateway del
reviewer 5534/1362 (caché 3956) = reservas settled 21061/5531 (caché 34952,
10 reservas); las 2 reservas huérfanas de `route_select` quedaron
`settled_unknown` (120.000 en riesgo, jamás liberadas) y abiertas = 0.

**No se repitió la aceptación**: reejecutar al reviewer habría repetido una
delegación cuyo consumo ya ocurrió y se liquidó (la ruta Claude además exige
agente `queued`). La ronda se cerró `failed` por el runtime; el árbitro no
llegó a emitir veredicto porque un especialista previo no entregó informe.
**Certificación funcional NO otorgada.**

## Limitaciones externas restantes

- El subproceso adaptador Claude puede morir tras turnos gateway ya
  liquidados (consumo conocido, resultado perdido): limitación del cliente
  instalado; el diseño fail-closed lo registra sin repetir la solicitud.
- Defecto menor del harness de esta aceptación: `tests[]` vacío en
  `tests-results.json` (los contadores ran/failures/errors sí son reales).
- Sandbox no ejercido en esta corrida (flag explícita del operador sintético,
  como en doc 33); la sesión coordinadora interactiva no forma parte de la
  aceptación (gateway y delegaciones reales sí).

Suites tras los arreglos: pilot **85/85**, orchestration **671/671 + 22/22**.
Hashes del artefacto: delegate.mjs `cf5940ff7c5cdd0c…`, audit.mjs
`9d1b76dfdfb8327a…`, ledger.mjs `4519ba5eec9c29ec…`; plugin instalado
sincronizado (uninstall+install, hashes repo = caché).
