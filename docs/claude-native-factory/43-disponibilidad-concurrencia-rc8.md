# 43 — P2: Concurrencia y disponibilidad de proveedor RC8

> Objetivo: planificar de forma DETERMINISTA qué tareas pueden solaparse
> (solo independientes y de motores distintos) y decidir cuota/cooldown de
> proveedor fail-closed (solo evidencia verificada permite ejecutar). Sin
> Use Balance ni modelos de pago. Módulo puro: sin red, sin base de datos,
> sin variables de entorno.

## 1. Planificador de concurrencia por olas

Implementación verificada en `control-center/src/api/adaptive-optimization.ts`:

- `planIndependentConcurrency(tasks, { engineOrder? })`: etapas
  topológicas deterministas (estratificación tipo Kahn).
- `planWaveConcurrency(waveId, tasks)`: envoltorio por ola, sin
  dependencias implícitas entre los miembros canónicos de una ola; exige un
  `waveId` no vacío.

Garantías fail-closed:

- Lanzan `RangeError`: `agentId` duplicados, `dependsOn` desconocidos y
  ciclos de dependencia.
- Las tareas con dependencias JAMÁS comparten etapa (una tarea solo entra
  en una etapa cuyas dependencias ya completaron etapas previas).
- Dentro de una etapa, las tareas se agrupan por motor con orden
  preferente (`engineOrder`, por defecto `claude` antes que `opencode`;
  motores desconocidos por primera aparición, determinista).
- Los agentes del mismo motor se SERIALIZAN en un solo grupo ordenado;
  solo los grupos de motores DISTINTOS en la misma etapa son paralelos
  (`parallel` es true únicamente con más de un grupo de motor).
- `EXECUTION_WAVES` no cambia: la secuenciación por olas sigue siendo
  externa a este módulo.

## 2. Integración en `runWave` (opt-in)

En `control-center/src/api/execution.ts`, el planificador se usa SOLO cuando
`adaptiveOptimization === true`: los grupos de la ola se derivan del plan y
se registra un resumen compacto de concurrencia (grupos de motor, pares
serializados dentro del mismo motor, pares independientes entre motores,
paralelo/serial). Sin la marca, el código original de agrupamiento
permanece intacto (comportamiento por defecto byte-idéntico).

## 3. Planificador de cuota/cooldown: `planProviderAvailability`

```ts
planProviderAvailability({ requiredProviderId, now, observations, preferredAlternatives? })
```

Fail-closed verificado:

- `allow` SOLO cuando el proveedor requerido (o una alternativa preferida,
  en orden) tiene explícitamente `available === true`, `quota.known === true`
  y `remaining` numérico finito `> 0`, con timestamps válidos.
- Cooldown activo válido ⇒ `cooldown` (y `wait` si no hay alternativa
  verificada), usando EXACTAMENTE el `cooldownUntil` observado y el
  `waitMs` derivado de él. NUNCA fabrica plazos (5-10 s, 300 s, etc.).
- Cuota agotada, `quota` desconocida o ausente, `available` ausente/falso,
  `cooldownUntil` o `resetAt` inválidos, u observaciones duplicadas ⇒
  `blocked` o `unknown`; nunca `allow`.
- Alternativa preferida verificada disponible ⇒ `switch`.
- `now` inválido (no ISO interpretable) ⇒ `RangeError`.
- Módulo puro: sin red, sin base de datos, sin variables de entorno.

## 4. Benchmark (fixtures sintéticos)

En `control-center/scripts/adaptive-optimization-benchmark.mts`, el fixture
sintético de concurrencia (5 agentes, `tester`→`reviewer` dependiente)
reporta: 10 pares naive → 4 pares independientes seguros (entre motores
distintos) + 2 pares serializados del mismo motor, con el ciclo de
dependencias artificial rechazado con `RangeError`. La cuota sintética
verifica `allow` (remaining > 0), `wait` (cooldown activo, espera exacta al
timestamp observado), `switch` (alternativa verificada) y `blocked`
(error 429 sin cooldown futuro, sin espera fabricada), con 0 invariantes
fallidas.

## 5. Cableado nativo real (opt-in) y límites honestos vigentes

Actualización RC8: el planificador YA está cableado al runtime nativo de
forma opt-in (`FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1`, solo el literal `"1"`
activa; por defecto desactivado y byte-idéntico en los campos y eventos de
optimización; la instrumentación `toolTelemetry` de `get_usage` es P0
preexistente y no depende del flag):

- **Concurrencia**: `native/runtime/ledger.mts` expone en `get_run` el campo
  ADITIVO `optimization.waveConcurrency`: `deriveWavePlan(agentIds)` +
  `planWaveConcurrency(waveId, tasks)` con los motores REALES del snapshot
  (una ola que no puede planificarse se reporta como `{waveId, error}` sin
  romper la respuesta; `advisory: true`). Es CONSULTIVO: nunca reordena ni
  ejecuta la ronda real.
- **Disponibilidad**: `native/runtime/provider-availability.mts` es un
  colector SOLO LECTURA del estado FAMR real (`DatabaseSync(...,
  {readOnly:true})`, cierre garantizado, jamás escribe) sobre
  `router_providers`, `router_models` (incluye `quota_kind`, `quota_json`,
  `cooldown_until`, `status`) y `router_provider_cooldowns`. Catálogo ≠
  cuota: un proveedor habilitado/conectado NO implica cuota conocida;
  `quota.known=true` SOLO con `quota_kind="known"` y `remaining` finito;
  `exhausted` no fabrica `remaining`; se reporta el cooldown máximo futuro
  observado tal cual. `native/runtime/delegate.mts` lo evalúa ANTES de
  reservar o ejecutar (rutas OpenCode y Claude real): evento
  `provider-availability`; `veto` SOLO si el estado explícito del proveedor
  requerido es `cooldown` o `exhausted`. Se excluye el candidato vetado;
  `vetoApplied` bloquea SIN reserva ni inferencia únicamente si no existe
  alternativa admitida por FAMR y no vetada. Se conserva la contingencia
  del router existente, incluso entre modelos de un mismo proveedor. `unknown`/`missing` son consultivos y NO
  bloquean ni conmutan (el plan puede decir `switch`/`blocked` por unknown;
  la delegación jamás actúa sobre ello). No hay segundo router.
- **Ciclos**: en la ejecución OpenCode, `detectUnproductiveToolCycles` sobre
  la telemetría real emite el campo aditivo `cycleSignal` y el evento
  `tool-cycle-signal`; señal CONSULTIVA: nunca cancela la ejecución ni altera
  consumo, tokens, reservas ni estado.

Sigue SIN existir: espera automática (`wait`) del runtime ante cooldown, ni
un router de contingencia adicional; sin Use Balance ni
modelos de pago habilitados; los controles económicos vigentes no cambian.
Sin inferencia real con proveedores: los estados se leen de la BD FAMR, no de
llamadas en vivo.

## 6. Validación

```bash
control-center/node_modules/.bin/tsx --test control-center/src/api/adaptive-optimization.test.ts
# Resultado: 30/30 PASS (incluye concurrencia y cuota fail-closed).

control-center/node_modules/.bin/tsx control-center/scripts/adaptive-optimization-benchmark.mts --json
# Resultado: exit 0, invariantesFallidas: 0.
```

El cableado nativo está cubierto por las pruebas P4 de
`native/test_pilot.py` (batería completa 108/108):
`test_native_optimization_provider_availability_unknown_and_veto` verifica
sobre FAMR sembrado real que `unknown` NO veta (la delegación mock se
ejecuta, evento `provider-availability` `veto:false`/`advisory:true` y el
motivo no afirma cuota conocida) y que el cooldown futuro del proveedor
requerido produce veto fail-closed SIN enviar prompt, sin reservas huérfanas
si no hay alternativa admitida. También se verifica una alternativa admitida
(y que con flag OFF no hay eventos ni campos
nuevos); `test_native_optimization_ledger_run_and_usage` verifica
`waveConcurrency` (stages bien formados, agentes únicos y coincidentes con el
roster) y que los conteos núcleo de `get_usage` son idénticos con flag OFF y
ON.
