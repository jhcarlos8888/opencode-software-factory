# 40 — P0/P2: Telemetría de huellas y detección de ciclos improductivos RC8

> Objetivo: distinguir llamadas repetidas con el mismo argumento (ciclo
> improductivo) de llamadas repetidas con argumentos distintos (progreso),
> usando SOLO telemetría auténtica. Análisis no bloqueante: nunca interrumpe
> la inferencia ni modifica permisos.

## 1. P0 — Telemetría de huellas: `trackCodeToolUsage`

Implementación verificada en `control-center/src/api/orchestration.ts`
(`trackCodeToolUsage(payload): OpenCodeToolTelemetry`):

- Escanea los payloads del hijo OpenCode en las formas v1/v2 evidenciadas
  (`parts[].tool` y `content[].type === "tool"`).
- Huella de argumento: SHA-256 truncado a 16 caracteres hexadecimales del
  JSON canónico y normalizado del argumento completo, calculada SOLO cuando
  existe evidencia explícita de argumento (`state.input`, `argument`,
  `args` o `input` definidos). Nunca se almacenan ni exponen argumentos
  crudos. El JSON canónico lo calcula `canonicalJsonStable`, que usa un
  centinela interno de fallo: ciclos de referencias, profundidad > 32 o
  valores no serializables de forma estable propagan el fallo y la función
  devuelve `null` (nunca una cadena truncada), de modo que no se fabrica
  huella y la llamada entra en `missing_telemetry`
  (`unknown.withoutFingerprint`).
- Deduplicación por identidad declarada; sin identidad, huella determinista
  de mensaje+posición (el mismo evento repetido no cuenta doble).
- Estructura retornada (`OpenCodeToolTelemetry`): `telemetryStatus`
  (`empty` / `complete` / `partial`), `totalCalls`, `duplicates`,
  `identities`, `calls`, `unique_count`, `repeat_count`, `fingerprints`,
  `progress`, `missing_telemetry` y `unknown` (contadores `withoutIdentity`,
  `withoutArgument`, `withoutResult`, `withoutFingerprint`).
- `countOpenCodeToolCalls` permanece SEPARADA: su contrato de
  nombres→conteos (nombres de herramienta y recuentos) se conserva intacto.

Integración aditiva verificada:

- `native/runtime/delegate.mts` adjunta en cada evento `usage-tokens` el
  campo `toolTelemetry` junto al campo `toolCalls` (campaña P0: campo
  nuevo, contrato anterior preservado).
- `native/runtime/ledger.mts` agrega ese campo de forma aditiva: los
  `unique_count`/`repeat_count` son por evento (por delegación) y NO se
  deduplican entre eventos distintos. Regla de estado del agregado:
  - Sin eventos con `toolTelemetry` ⇒ `unknown` (estado vacío explícito,
    sin datos inventados).
  - Si hay eventos con telemetría y además eventos usage-tokens sin
    `toolTelemetry`, o algún `telemetryStatus` es `partial`/`empty`,
    inválido o ausente ⇒ `partial`.
  - `complete` SOLO si todos los eventos usage-tokens válidos traen
    `toolTelemetry` con `telemetryStatus: "complete"` y no hay status
    parcial/empty/inválido.
- `scripts/extract-metrics.py` parsea explícitamente el campo
  `toolTelemetry` de los eventos `usage-tokens` y lo agrega en la sección
  dedicada `toolCalls.telemetry` (aparte de `byAgent`/`byTool`/
  `repeatedToolCalls`; claves numéricas ajenas ignoradas), sin fabricar
  huellas: el campo superior `grepFingerprints` permanece `"unavailable"`
  (doc 39).

Pruebas: `control-center/src/api/opencode-telemetry.test.ts` → 24/24 PASS.

## 2. P2 — Detección de ciclos: `detectUnproductiveToolCycles`

Implementación verificada en `control-center/src/api/adaptive-optimization.ts`:

```ts
detectUnproductiveToolCycles(telemetry, { minRepeatedCalls? })
```

- Umbral: `minRepeatedCalls` por defecto `3`; debe ser entero `>= 2`, en
  caso contrario lanza `RangeError`.
- Señal de ciclo OBSERVADA para una clave `agent:tool` únicamente cuando:
  1. `missing_telemetry[key]` es falso (identidad, argumento, resultado y
     huella presentes en todas sus llamadas), y
  2. `unique_count[key] === 1` (un solo argumento distinto), y
  3. las ocurrencias totales respaldadas por huella
     (`unique_count + repeat_count`) alcanzan el umbral.
- La señal incluye solo huellas, conteos, evidencia y motivo; jamás
  argumentos crudos.
- Llamadas repetidas con MÁS de una huella se registran aparte en
  `repeatedWithProgress` y NO se afirman como ciclos (hay progreso).

Reglas de honestidad de estado:

- Telemetría vacía, ausente o parcial ⇒ `status: "unknown"` con motivos
  explícitos. Jamás se reporta como `no-evidence`.
- `status: "no-evidence"` SOLO cuando `telemetryStatus === "complete"` y no
  quedan claves sin evidencia completa de huella.

## 3. Carácter del detector: análisis, no bloqueo

- El detector es análisis puro y opt-in: NO interrumpe la inferencia en
  curso, NO cancela fases y NO cambia permisos.
- No existe todavía un corte automático de presupuesto derivado de las
  señales de ciclo (pendiente; doc 45).

## 4. Validación

```bash
control-center/node_modules/.bin/tsx --test control-center/src/api/opencode-telemetry.test.ts
# Resultado: 24/24 PASS.
```

El benchmark determinista (`control-center/scripts/adaptive-optimization-benchmark.mts`,
doc 44) verifica sobre fixtures sintéticos: ciclo con 3 huellas idénticas ⇒
`observed`; 2 huellas idénticas bajo umbral ⇒ `no-evidence`; repetición con
progreso ⇒ `repeatedWithProgress` (no ciclo); telemetría parcial/vacía ⇒
`unknown`; y que las señales nunca exponen argumentos crudos.
