# 39 — P0: Línea base reproducible RC8

> Fuente de verdad: `scripts/extract-metrics.py` y sus pruebas
> `scripts/extract-metrics.test.py`. Este documento describe únicamente el
> comportamiento verificado del extractor y la validación real (solo lectura)
> ejecutada contra las evidencias persistentes de las rondas de aceptación.

## 1. Extractor P0: `scripts/extract-metrics.py`

Comportamiento verificado en el código y en las pruebas:

- Lee archivos `*.json` de evidencia (nombres que contienen `evidence`) del
  directorio por defecto `~/.local/state/factory-integration-backups/`.
  La lista es determinista (ordenada) y se deduplica por ruta real
  (los symlinks que apuntan al mismo archivo no cuentan doble).
- Salida EXCLUSIVAMENTE JSON por stdout, o a archivo con `--output FILE`.
  Todos los mensajes informativos y de error van a stderr.
- Códigos de salida: `0` si se produjo JSON; `1` si no hay archivos de
  evidencia; `2` si hay archivos pero ninguno se pudo procesar.
- Consume estructuras auténticas `run.rows`, `agents.rows`, `events.rows`,
  `reservations.rows`, y usa claves únicas derivadas de `runId`/`threadId`.
  Los archivos JSON auxiliares que no tienen forma de ronda (p. ej.
  `build-evidence.json`) se omiten y se contabilizan como
  `files_skipped_not_round`.

## 2. Reglas de contabilidad (documentadas y aplicadas)

- Consumo CONOCIDO solo desde las claves anidadas `usage.*` del evento
  `usage-tokens`: `input`, `output`, `reasoning`, `cache.read`,
  `cache.write`, `costUsd`. Las claves top-level equivalentes solo se usan
  como fallback cuando la clave anidada correspondiente no existe, para
  evitar doble conteo. Para la escritura de caché el fallback es
  `usage.cache.write` → `cacheWriteTokens` → `cacheCreationTokens`.
- Un evento con `usage: null` o `usageKnown: false` es consumo DESCONOCIDO:
  se cuenta como evento desconocido y su `budgetTokens` se acumula como
  presupuesto en riesgo. Nunca se reporta como consumo 0.
- Las reservas (`reservations.rows`) se reconcilian por separado y NUNCA se
  suman a usage-tokens: `settled_unknown` y `open` cuentan como presupuesto
  en riesgo (`max_tokens`); `released` se libera y no supone riesgo.
- El `consumption_json` de una reserva settled usa las claves auténticas
  `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheCreationTokens`
  (mapeadas a `input`/`output`/`cacheRead`/`cacheWrite` del agregado).
  `consumptionKnown` solo pasa a `true` si la fila settled aporta al menos
  una clave numérica reconocida; si no (dict vacío, claves desconocidas o
  JSON inválido), la fila se contabiliza en `consumptionUnknown` y nunca se
  reporta consumo 0 como conocido.
- Duraciones (`started_at`/`finished_at`): si alguna marca no es parseable,
  o ambas lo son pero mezclan naive y aware (zonas horarias no comparables),
  `durationSeconds` es `null` (duración desconocida) sin lanzar excepción;
  con pares comparables se mantiene el cálculo exacto redondeado a
  milisegundos.
- La telemetría auténtica `toolTelemetry` de los eventos `usage-tokens`
  (forma `OpenCodeToolTelemetry`: `telemetryStatus`, `totalCalls`,
  `duplicates`, `calls`, `unique_count`, `repeat_count`, `fingerprints`,
  `missing_telemetry`, `unknown` con `withoutIdentity`/`withoutArgument`/
  `withoutResult`/`withoutFingerprint`) se parsea explícitamente y se agrega
  en la sección dedicada `toolCalls.telemetry` (`events`,
  `eventsWithTelemetry`, `eventsWithoutTelemetry`, `statuses`, `totalCalls`,
  `duplicates`, `calls`, `uniqueCount`, `repeatCount`, `fingerprints`,
  `missingTelemetry`, `unknown`), sin mezclarla con el contrato
  `byAgent`/`byTool`/`repeatedToolCalls`. Las claves numéricas ajenas (p. ej.
  un `totalCalls` top-level fuera de `toolTelemetry`) se ignoran.
- NO se fabrican huellas de argumentos: si la evidencia no contiene
  telemetría auténtica de argumentos, el reporte declara
  `grepFingerprints: "unavailable"` en lugar de inventar datos. Las huellas
  auténticas presentes en `toolTelemetry` quedan solo en
  `toolCalls.telemetry.fingerprints` (huellas string únicas observadas);
  el campo superior `grepFingerprints` permanece `"unavailable"`.

## 3. Validación real (solo lectura) contra evidencias persistentes

`python3 scripts/extract-metrics.test.py` incluye una batería
(`RealEvidenceTestCase`) que se omite si el directorio de evidencias no
existe en la máquina y, en caso contrario, valida las 4 rondas persistentes
reales leyéndolas SIN modificarlas:

| Ronda (marcador en el nombre del archivo) | Agentes | Duración (`durationSeconds`, s) |
|---|---|---|
| `acceptance-deep-final-93ddb259` | 7 | 75.027 |
| `acceptance-java-final-e8d06666` | 7 | 154.309 |
| `acceptance-seclab-cdf7aead` | 7 | 273.033 |
| `acceptance-phase4-rea-d9604d2e` | 1 | 25.566 |

Verificaciones adicionales afirmadas por esas pruebas reales:

- La ronda REA (`acceptance-phase4-rea-d9604d2e`) tiene 0 reservas sin que
  el extractor lo trate como error (`totalReservations: 0`,
  `atRiskMaxTokens: 0`).
- Cada ronda procesada registra eventos de telemetría (conteo de eventos
  > 0) y `runId`/`threadId` no vacíos.
- Los archivos auxiliares no-ronda se excluyen del resumen
  (`build-evidence.json`, `pre-master` no aparecen entre los reportes).
- Las duraciones se reconstruyen de los metadatos persistidos
  (`started_at`/`finished_at`); los valores antiguos de 65 s (Java) y 85 s
  (Seclab) no tienen soporte en la evidencia y quedan descartados.

## 4. Comandos

```bash
# Suite completa del extractor (incluye la validación real de solo lectura):
python3 scripts/extract-metrics.test.py
# Resultado registrado: 29/29 PASS.

# Extracción reproducible del reporte:
python3 scripts/extract-metrics.py --runs ~/.local/state/factory-integration-backups
python3 scripts/extract-metrics.py --runs ~/.local/state/factory-integration-backups --output /tmp/opencode/metrics-rc8.json
```

## 5. Alcance de este documento

- Este documento NO publica tablas de tokens ni de `toolCalls` por agente:
  esas tablas antiguas no eran reproducibles desde la evidencia y se
  eliminaron. La única línea base afirmable hoy es la de la sección 3.
- Los fingerprints de argumentos por ronda requieren la telemetría de
  `trackCodeToolUsage` (doc 40); sin ella, el extractor declara
  `grepFingerprints: "unavailable"`.

## 6. Próximos pasos

- Versionar `scripts/extract-metrics.py` junto con estos documentos: es la
  fuente de verdad de las métricas futuras.
- Sustituir cualquier resumen manual de rondas por la salida del extractor.
- Continuar en P0/P2 con la telemetría de huellas de argumentos (doc 40),
  que habilita el análisis de repeticiones exactas sin inventar datos.
