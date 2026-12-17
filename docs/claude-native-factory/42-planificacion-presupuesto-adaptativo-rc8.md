# 42 — P2: Presupuestos adaptativos RC8

> Objetivo: acotar la VISTA selectiva de handoffs por rol/nivel, siempre
> dentro de las cápsulas base existentes (nunca elevar límites), protegiendo
> los roles críticos de evidencia y manteniendo los informes ORIGINALES
> íntegros en el ledger. Opt-in: sin la marca, el comportamiento es
> byte-idéntico al anterior.

## 1. Contrato: `planAdaptiveBudget`

Implementación verificada en `control-center/src/api/adaptive-optimization.ts`:

```ts
planAdaptiveBudget({ agentId, tier, changesExpected? }): AdaptiveBudgetPlan
```

Cápsulas base (coinciden exactamente con los valores por defecto de
`renderSelectiveHandoffBlock` en `orchestration.ts`):

| Campo | Cápsula (cap) | Suelo (floor) |
|---|---|---|
| `totalBudget` | 6000 | 3600 |
| `verificationBudget` | 2400 | 1600 |
| `sectionBudget` | 1200 | 800 |
| `fallbackBudget` | 2600 | 1600 |

Invariante de integridad: `maxReportChars = 48000` (`MAX_HANDOFF_OUTPUT_CHARS`
de `orchestration.ts`). Los informes ORIGINALES completos permanecen
persistidos en el ledger de la ejecución; el límite solo acota la vista.

Valores por nivel para roles NO críticos de evidencia (ya entre suelo y
cápsula):

| Nivel | total | verificación | sección | respaldo |
|---|---|---|---|---|
| 1 | 3600 | 1600 | 800 | 1600 |
| 2 | 4200 | 1800 | 900 | 1800 |
| 3 | 5400 | 2000 | 1100 | 2400 |
| 4 | 6000 | 2400 | 1200 | 2600 |

Roles críticos de evidencia: `tester`, `reviewer`, `cloud-arbiter`. Mantienen
las cápsulas 6000/2400/1200/2600 en TODOS los niveles (nivel 1 incluido):
nunca se reduce la evidencia de verificación.

Garantías: todos los valores son enteros recortados entre suelo y cápsula
(defensa en profundidad: aunque la tabla cambiara, jamás se supera la
cápsula base) y nunca se elevan cápsulas.

## 2. Integración (opt-in, desactivada por defecto)

- `resolveAdaptiveHarness(true)` activa el campo opcional
  `adaptiveOptimization: true` (`control-center/src/api/adaptive-harness.ts`);
  el snapshot de configuración de la ejecución (`database.ts`) incorpora el
  campo opcional correspondiente (ausente en registros históricos).
- En `makeAgentPrompt` (`control-center/src/api/execution.ts`), SOLO cuando
  `selectiveHandoffs && adaptiveOptimization`:
  - el nivel se lee del snapshot de la ejecución (`adaptiveTier`; 1-4, y
    cualquier otro valor ⇒ nivel 4, cápsulas exactas), y
  - el presupuesto planificado se pasa a `renderSelectiveHandoffBlock` para
    los destinatarios ordinarios; el `cloud-arbiter` conserva los handoffs
    íntegros (su mandato es comparar los informes completos).
- Sin la marca (ausente o `false`), `renderSelectiveHandoffBlock` se invoca
  con sus valores por defecto exactos: los prompts adaptativos y
  tradicionales previos permanecen byte-idénticos.
- El modo directo y el perfil `security-audit` no cambian. No se incrementa
  ningún límite global de tokens en runtime.

### 2.1 Cableado nativo opt-in (`FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1`)

Existe además integración real en el runtime nativo, SOLO con el flag (solo
el literal `"1"` activa; por defecto desactivada y byte-idéntica en los
campos y eventos de optimización; la instrumentación `toolTelemetry` de
`get_usage` es P0 preexistente y no depende del flag):

- `native/runtime/planner.mts`: con flag, `plan_task` añade el campo
  ADITIVO `optimization.adaptiveBudgets`: un `planAdaptiveBudget({agentId,
  tier: roster.tier, changesExpected?})` por cada agente del roster (tier
  real, `changesExpected` solo si es booleano), `advisory: true` y nota
  consultiva («nunca amplían cápsulas base ni autorizan ejecución»). Error ⇒
  `adaptiveBudgets: []` con error redactado, sin romper el plan. Sin flag no
  se añade nada (verificado byte a byte contra el bundle del planner en
  HEAD).
- `native/runtime/ledger.mts`: con flag, `get_run` añade
  `optimization.handoffViews`: por cada agente con handoff persistido
  (`getExecutionAgentHandoffOutput`), una vista determinista
  `renderSelectiveHandoffBlock(result, planAdaptiveBudget({agentId, tier: 4,
  changesExpected?}).selectiveHandoff)` con `blockChars` y el `handoffId`
  real; el informe ORIGINAL permanece íntegro en el ledger. Sin flag, las
  respuestas de `get_run` son idénticas (verificado en la prueba P4).

## 3. Benchmark determinista (fixtures SINTÉTICOS)

`control-center/scripts/adaptive-optimization-benchmark.mts` usa solo
fixtures sintéticos, sin llamadas a proveedores ni consumo real. En sus
fixtures (7 roles × 4 niveles), los caracteres de presupuesto agregados
pasan de 168000 (cápsulas base) a 148800 (planificados), una reducción del
11%, con 0 invariantes fallidas.

IMPORTANTE: estas cifras son CARACTERES declarados sobre fixtures
sintéticos. NO son tokens reales ni ahorros de producción medidos
(certificación end-to-end pendiente; doc 45).

## 4. Validación

```bash
control-center/node_modules/.bin/tsx --test control-center/src/api/adaptive-optimization.test.ts
# Resultado: 30/30 PASS.

control-center/node_modules/.bin/tsx control-center/scripts/adaptive-optimization-benchmark.mts --json
# Resultado: exit 0, invariantesFallidas: 0,
# totalBaselineChars 168000 → totalPlanificadoChars 148800 (reduccionPct 11).
```

El benchmark verifica además, por cada rol/nivel: enteros entre suelo y
cápsula, `maxReportChars === 48000`, y protección de verificación/total para
los roles de evidencia.

La prueba P4 `test_native_optimization_planner_modes` (`native/test_pilot.py`,
contra el artefacto construido) verifica además el cableado real: con flag
OFF `plan_task` no tiene clave `optimization` y conserva Quick (1 agente) y
Deep (7); con flag ON los presupuestos consultivos están alineados con el
roster (mismos ids y orden, tier real, rangos de suelo/cápsula,
`maxReportChars` 48000 y roles críticos en 6000/2400/1200/2600) sin alterar
la modalidad elegida.
