# 44 — Validación comparativa RC8

> Regla vigente: cada mejora debe demostrarse con mediciones reales y
> reproducibles. No se acepta reducción de consumo a costa de perder
> calidad, pruebas, seguridad o trazabilidad. Los benchmarks sintéticos
> caracterizan el comportamiento determinista; la medición con proveedores
> reales sigue pendiente (doc 45).

## 1. Batería de validación ejecutada (2026-12-16, todas PASS)

| # | Comando | Resultado |
|---|---|---|
| 1 | `python3 -m unittest native/test_pilot.py` | 108/108 OK (exit 0) |
| 2 | `control-center/node_modules/.bin/tsx --test control-center/src/api/opencode-telemetry.test.ts` | 27/27 pass, 0 fail |
| 3 | `control-center/node_modules/.bin/tsx --test control-center/src/api/adaptive-optimization.test.ts` | 30/30 pass, 0 fail |
| 4 | `control-center/node_modules/.bin/tsx --test control-center/src/api/selective-context.test.ts` | 19/19 pass, 0 fail |
| 5 | `control-center/node_modules/.bin/tsx control-center/scripts/adaptive-optimization-benchmark.mts --json` | exit 0, `invariantesFallidas: 0` (reducción presupuestaria 11% sobre fixtures sintéticos) |
| 6 | `control-center/node_modules/.bin/tsx native/scripts/native-optimization-benchmark.mts --json` | exit 0, `invariantsFailed: 0` (5 casos; ver §2) |
| 7 | `python3 scripts/extract-metrics.test.py` | 29/29 OK |
| 8 | `python3 scripts/selective-context.test.py` | 10/10 OK (variante Python del CLI, actualizada en la serie; indexa solo `.opencode/skills`) |
| 9 | `npm --prefix control-center run test:orchestration` | 741 pass + 22 pass, 0 fail |
| 10 | `npm --prefix control-center run typecheck` | exit 0 |
| 11 | `npm --prefix control-center run verify` | exit 0 (0 vulnerabilidades prod, 741+22, security-audit PASS, 8+25 python OK, 7 agentes, self-test instalador PASS) |
| 12 | `claude plugin validate native/dist/factory --strict` | PASS (2 avisos cosméticos preexistentes: ICON_MISSING y PRIVACY_URL_MISSING) |
| 13 | `bash -n scripts/factory-claude.sh` | exit 0 |
| 14 | `python3 -m py_compile native/test_pilot.py` | exit 0 |
| 15 | `git diff --check` | exit 0 |
| 16 | `control-center/node_modules/.bin/tsx --test native/runtime/provider-availability.test.mts` | 5/5 pass, 0 fail (regresión multi-modelo del mismo proveedor: el requerido se ancla a SU modelo — incluso si está ausente de `authorizedModels`, su pin manda y un `exhausted` veta —; unknown no veta; cooldown futuro del proveedor requerido veta) |

Reconstrucción oficial del artefacto ejecutada antes de la batería:
`FACTORY_BACKUPS_DIR=/tmp/opencode/pre-update-backups bash
scripts/factory-claude.sh update` → exit 0. Respaldo vigente de la
reconstrucción FINAL (tras los fixes de la revisión) en
`/tmp/opencode/pre-update-backups/pre-update-20261216211024/factory-dist`;
las reconstrucciones intermedias quedaron respaldadas en
`pre-update-20261216191721/factory-dist` y
`pre-update-20261216204951/factory-dist`.
No se sincronizó ni publicó el plugin.

Estos son los recuentos exactos de la batería ejecutada el 2026-12-16. No
se citan nombres de pruebas ni contadores anteriores que no estén en esta
tabla.

## 2. Benchmark nativo P5 (nuevo) y su lectura honesta

`native/scripts/native-optimization-benchmark.mts`: determinista, solo
fixtures sintéticos (skills temporales, sin red, sin BD, sin inferencia),
mide el prompt COMPLETO con flag OFF vs ON vía
`composeNativeDelegationPrompt`. Resultado real: `invariantsFailed: 0` en 5
casos (`selected_architect`, `selected_tester`, `fallback_sin_match`,
`fallback_margen`, `dedupe_exacto`), baselineChars 5290 → optimizedChars
20639, deltaChars +15349.

LECTURA OBLIGATORIA: en modo `selected` el prompt CRECE porque adjunta
evidencia íntegra con procedencia — NO es un ahorro de tokens ni una
reducción. Los casos fallback (sin match, margen) y el dedupe exacto dan
delta 0 (prompt byte-idéntico al baseline). No se afirman tokens reales,
caché, latencia ni ahorros de producción.

## 2bis. Qué mide (y qué no mide) el benchmark sintético del Control Center

`control-center/scripts/adaptive-optimization-benchmark.mts`:

- Usa SOLO fixtures sintéticos: telemetría de huellas generada con
  `trackCodeToolUsage`, presupuestos planificados con `planAdaptiveBudget`
  (7 roles × 4 niveles), concurrencia planificada con
  `planIndependentConcurrency` y cuota/cooldown con
  `planProviderAvailability`. Sin llamadas a proveedores, sin consumo de
  cuota y sin tocar la base de datos real (estado aislado en temporal).
- Resultados registrados: presupuesto agregado 168000 → 148800 caracteres
  (−11%) en sus fixtures sintéticos; concurrencia 10 pares naive → 4 pares
  independientes entre motores + 2 pares serializados del mismo motor;
  cuota `allow`/`wait`/`switch`/`blocked` verificados; 0 invariantes
  fallidas.
- IMPORTANTE: esas cifras son CARACTERES declarados sobre fixtures
  sintéticos, NO tokens reales ni ahorros de producción medidos.

## 3. Políticas de comparación (sin inferencia externa primero)

- Cualquier cambio en consumo, latencia o contexto se valida primero con
  fixtures y pruebas sin inferencia externa (tablas 1-6 y suites de
  orquestación/typecheck/verify).
- Un benchmark con proveedor real (tareas equivalentes y reproducibles,
  antes/después, con comando exacto, salida, consumo y tiempo) solo procede
  con autorización y cuota disponibles; en esta etapa NO se ejecutó ninguno
  (doc 45).
- No se comparan proyectos de distinta complejidad como si fueran
  equivalentes, y no se reducen tokens eliminando lecturas esenciales,
  omitiendo pruebas, sacrificando seguridad (scanners) ni recortando el
  contexto por debajo de la funcionalidad requerida.

## 4. Integridad y trazabilidad

- La validación de las evidencias persistentes (doc 39) es de SOLO LECTURA:
  las 4 rondas de aceptación no se modifican al extraer métricas.
- `npm --prefix control-center run verify` incluye la auditoría de
  dependencias (0 vulnerabilidades en producción) y la verificación de la
  fábrica (`verify-factory.sh`).
- `git diff --check` limpio: sin espacios finales ni errores de whitespace
  en los cambios.

## 5. Resumen

La validación comparativa RC8 se apoya en suites deterministas (telemetría,
adaptive-optimization, extractor de métricas, contexto selectivo, piloto
nativo, benchmarks de Control Center y nativo) más la batería de
orquestación/typecheck/verify. Las mejoras afirmables hoy son de carácter
determinista y opt-in; la comparación con consumo real de proveedores queda
explícitamente pendiente y no se afirma. En el benchmark nativo, el modo
`selected` crece el prompt (evidencia íntegra adjunta): es un cambio de
composición, no un ahorro.


## 6. Cierre de integridad y continuidad — 2026-12-17

El informe observado y redactado se conserva completo antes de generar
vistas. Se distingue procedencia runtime-observed de declared, se impide
sobrescribir el observado y se comprueban hash, longitudes e identidad al
recuperar y transferir. Las consultas se aíslan por proyecto y las páginas
respetan los límites Unicode. Los eventos de uso conservan su JSON válido.

`handoffRefs` admite hasta seis IDs de informes observados de la misma
ronda. El runtime adjunta los originales verificados, no un resumen,
antes de invocar cualquiera de los motores. Los límites de almacenamiento
(2 millones de caracteres), instrucciones (20.000) y contexto compuesto
(90.000 antes del sufijo) son explícitos. Los límites de transporte del
ejecutor pueden ser inferiores. No se certifica un original histórico que
ya fue truncado.

Prueba de cadena con ejecutores de contrato: Claude produce un informe
superior a 48.000 caracteres; OpenCode recibe su contenido exacto; Claude
revisor recibe ambos informes y comprueba sus marcadores críticos. Se
rechaza una referencia inválida antes de ejecutar, una sobrescritura
declarada y la lectura cruzada entre proyectos. Se prueba además la
contingencia legítima FAMR con candidato requerido no disponible.

Validación de cierre:
- Piloto: 114 casos ejecutados; 113 OK y un fixture de delegación rechazado
  porque omitía las instrucciones obligatorias. Fixture corregido para
  verificar bloqueo de autorización con instrucciones válidas y rechazo
  independiente del argumento ausente; reejecución individual 1/1 OK.
  No se afirma una única ejecución completa 114/114.
- Orquestación: 749 OK; Node: 22 OK; typecheck y verify: OK; auditoría
  de dependencias: 0 vulnerabilidades reportadas; self-test instalador OK.
- Extractor: 29 OK; CLI de contexto: 10 OK; disponibilidad: 5 OK.
- Ambos benchmarks sintéticos: cero invariantes fallidas. El benchmark
  nativo sigue mostrando crecimiento de caracteres, no ahorro real.
- Artefacto reconstruido y validado estrictamente; avisos preexistentes
  de metadatos del plugin. Sin inferencia externa ni medición real nueva.

La optimización experimental permanece opt-in. La integridad, recuperación
y transferencia de handoffs no dependen de activarla.
