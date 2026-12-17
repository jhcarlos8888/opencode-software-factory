/**
 * Benchmark reproducible — Fase 10 (adaptive optimization, opt-in).
 *
 * Evalúa los tres planificadores deterministas sobre FIXTURES SINTÉTICOS y
 * compara el comportamiento base (cápsulas por defecto) con los presupuestos
 * planificados y la concurrencia planificada.
 *
 * NO ejecuta llamadas a proveedores ni consume cuota, no toca la base de
 * datos real (FACTORY_STATE_DIR aislado) y no hace llamadas de red. Todas las
 * métricas son caracteres declarados y pares de concurrencia; las cifras NO
 * representan tokens reales (certificación end-to-end pendiente).
 *
 * Uso: cd control-center && npx tsx scripts/adaptive-optimization-benchmark.mts [--json]
 * Sale con código distinto de 0 si algún invariante falla.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const isolatedStateDir = mkdtempSync(join(tmpdir(), "factory-adaptive-optimization-benchmark-"));
process.env.FACTORY_STATE_DIR = isolatedStateDir;

const {
  detectUnproductiveToolCycles, planAdaptiveBudget, planIndependentConcurrency, planProviderAvailability,
  ADAPTIVE_BUDGET_CAPS, ADAPTIVE_BUDGET_FLOORS
} = await import("../src/api/adaptive-optimization.ts");
const { trackCodeToolUsage } = await import("../src/api/orchestration.ts");
type OpenCodeToolTelemetry = import("../src/api/orchestration.ts").OpenCodeToolTelemetry;
type AdaptiveTier = import("../src/api/adaptive-harness.ts").AdaptiveTier;

const failures: string[] = [];
function invariant(condition: boolean, message: string): void {
  if (!condition) failures.push("INVARIANTE FALLIDA: " + message);
}

// ---------------------------------------------------------------------------
// 1 · Ciclos improductivos (fixtures sintéticos de telemetría)
// ---------------------------------------------------------------------------

function toolMessages(agent: string, tool: string, ids: string[], args: unknown[]): unknown[] {
  return ids.map((id, index) => ({
    agent,
    content: [{ type: "tool", name: tool, id, state: { input: args[index]!, status: "completed" } }]
  }));
}

const observedTelemetry: OpenCodeToolTelemetry = trackCodeToolUsage(
  toolMessages("tester", "edit", ["c1", "c2", "c3"], [
    { path: "fixture-a.ts" }, { path: "fixture-a.ts" }, { path: "fixture-a.ts" }
  ])
);
const boundaryTelemetry: OpenCodeToolTelemetry = trackCodeToolUsage(
  toolMessages("tester", "edit", ["c1", "c2"], [{ path: "fixture-a.ts" }, { path: "fixture-a.ts" }])
);
const progressTelemetry: OpenCodeToolTelemetry = trackCodeToolUsage(
  toolMessages("tester", "edit", ["c1", "c2", "c3"], [
    { path: "fixture-a.ts" }, { path: "fixture-a.ts" }, { path: "fixture-b.ts" }
  ])
);
const partialTelemetry: OpenCodeToolTelemetry = trackCodeToolUsage([{
  agent: "tester",
  content: [{ type: "tool", name: "read", id: "x1", state: { input: { file: "fixture-a.ts" } } }]
}]);

const observedCycle = detectUnproductiveToolCycles(observedTelemetry);
const boundaryCycle = detectUnproductiveToolCycles(boundaryTelemetry);
const progressCycle = detectUnproductiveToolCycles(progressTelemetry);
const partialCycle = detectUnproductiveToolCycles(partialTelemetry);
const emptyCycle = detectUnproductiveToolCycles(trackCodeToolUsage([]));

invariant(observedCycle.status === "observed", "ciclo con 3 huellas idénticas debe ser observed");
invariant(observedCycle.signals.length === 1, "un solo ciclo observado");
invariant(observedCycle.signals[0]!.totalOccurrences === 3, "3 ocurrencias respaldadas por huella");
invariant(boundaryCycle.status === "no-evidence", "2 huellas idénticas por debajo del umbral ⇒ no-evidence");
invariant(progressCycle.status === "no-evidence" && progressCycle.repeatedWithProgress.length === 1,
  "repetición con progreso (2 huellas) no se afirma como ciclo");
invariant(partialCycle.status === "unknown", "telemetría parcial ⇒ unknown");
invariant(emptyCycle.status === "unknown", "telemetría vacía ⇒ unknown");
invariant(!JSON.stringify(observedCycle).includes("fixture-a.ts"), "las señales nunca exponen argumentos crudos");

// ---------------------------------------------------------------------------
// 2 · Presupuestos: cápsulas base vs. planificados (7 roles × 4 niveles)
// ---------------------------------------------------------------------------

const AGENTS = ["architect", "build", "implementer", "reviewer", "tester", "reverse", "cloud-arbiter"];
const EVIDENCE_ROLES = ["tester", "reviewer", "cloud-arbiter"];
const TIERS: AdaptiveTier[] = [1, 2, 3, 4];

let baselineTotal = 0;
let plannedTotal = 0;
const budgetRows: Array<Record<string, unknown>> = [];
for (const agentId of AGENTS) {
  for (const tier of TIERS) {
    const baseline = ADAPTIVE_BUDGET_CAPS.totalBudget;
    const plan = planAdaptiveBudget({ agentId, tier });
    const planned = plan.selectiveHandoff.totalBudget;
    baselineTotal += baseline;
    plannedTotal += planned;
    for (const key of ["totalBudget", "verificationBudget", "sectionBudget", "fallbackBudget"] as const) {
      invariant(Number.isInteger(plan.selectiveHandoff[key]),
        key + " entero para " + agentId + " nivel " + tier);
      invariant(plan.selectiveHandoff[key] >= ADAPTIVE_BUDGET_FLOORS[key],
        key + " >= suelo para " + agentId + " nivel " + tier);
      invariant(plan.selectiveHandoff[key] <= ADAPTIVE_BUDGET_CAPS[key],
        key + " <= cápsula para " + agentId + " nivel " + tier);
    }
    invariant(plan.maxReportChars === 48000, "límite de informe 48000 para " + agentId);
    if (EVIDENCE_ROLES.includes(agentId)) {
      invariant(plan.selectiveHandoff.verificationBudget === ADAPTIVE_BUDGET_CAPS.verificationBudget,
        "verificación protegida para " + agentId);
      invariant(plan.selectiveHandoff.totalBudget === ADAPTIVE_BUDGET_CAPS.totalBudget,
        "total protegido para " + agentId);
    }
    budgetRows.push({ agente: agentId, nivel: tier, totalBaseline: baseline, totalPlanificado: planned });
  }
}
const budgetReductionPct = baselineTotal > 0
  ? Math.round((1 - plannedTotal / baselineTotal) * 100)
  : 0;

// ---------------------------------------------------------------------------
// 3 · Concurrencia: todos-contra-todos (naive) vs. planificada
// ---------------------------------------------------------------------------

const WAVE_TASKS = [
  { agentId: "architect", engine: "claude" },
  { agentId: "build", engine: "opencode" },
  { agentId: "implementer", engine: "claude" },
  { agentId: "tester", engine: "opencode" },
  { agentId: "reviewer", engine: "claude", dependsOn: ["tester"] }
];
const wavePlan = planIndependentConcurrency(WAVE_TASKS);
const naivePairCount = WAVE_TASKS.length * (WAVE_TASKS.length - 1) / 2;
invariant(wavePlan.stages.length >= 2, "la dependencia tester→reviewer crea al menos 2 etapas");
for (const [left, right] of wavePlan.independentPairs) {
  const leftEngine = WAVE_TASKS.find((task) => task.agentId === left)!.engine;
  const rightEngine = WAVE_TASKS.find((task) => task.agentId === right)!.engine;
  invariant(leftEngine !== rightEngine, "par independiente " + left + "/" + right + " es entre motores distintos");
}
for (const [left, right] of wavePlan.serializedSameEnginePairs) {
  const leftEngine = WAVE_TASKS.find((task) => task.agentId === left)!.engine;
  const rightEngine = WAVE_TASKS.find((task) => task.agentId === right)!.engine;
  invariant(leftEngine === rightEngine, "par serializado " + left + "/" + right + " es del mismo motor");
}
// reviewer depende de tester: nunca pueden compartir etapa ni par.
invariant(!wavePlan.independentPairs.some(([a, b]) =>
  (a === "reviewer" && b === "tester") || (a === "tester" && b === "reviewer")),
  "las tareas dependientes nunca se emparejan como independientes");
invariant(!wavePlan.serializedSameEnginePairs.some(([a, b]) =>
  (a === "reviewer" && b === "tester") || (a === "tester" && b === "reviewer")),
  "las tareas dependientes nunca se emparejan como serializadas del mismo motor");
let failedCycleCheck: string | null = null;
try {
  planIndependentConcurrency([
    { agentId: "a", engine: "claude", dependsOn: ["b"] },
    { agentId: "b", engine: "opencode", dependsOn: ["a"] }
  ]);
} catch {
  failedCycleCheck = "rechazado con RangeError (fail-closed)";
}
invariant(failedCycleCheck !== null, "el ciclo de dependencias debe rechazarse");

// ---------------------------------------------------------------------------
// 4 · Cuota/cooldown fail-closed (fixtures sintéticos, sin red)
// ---------------------------------------------------------------------------

const NOW = "2026-12-16T10:00:00.000Z";
const quotaAllow = planProviderAvailability({
  requiredProviderId: "proveedor-sintetico-a", now: NOW,
  observations: [{ providerId: "proveedor-sintetico-a", available: true, quota: { known: true, remaining: 42 } }]
});
const quotaWait = planProviderAvailability({
  requiredProviderId: "proveedor-sintetico-b", now: NOW,
  observations: [{
    providerId: "proveedor-sintetico-b", available: true, cooldownUntil: "2026-12-16T10:05:00.000Z",
    quota: { known: true, remaining: 3 }
  }]
});
const quotaSwitch = planProviderAvailability({
  requiredProviderId: "proveedor-sintetico-c", now: NOW,
  observations: [
    { providerId: "proveedor-sintetico-c", available: false },
    { providerId: "proveedor-sintetico-alt", available: true, quota: { known: true, remaining: 9 } }
  ],
  preferredAlternatives: ["proveedor-sintetico-alt"]
});
const quotaBlocked = planProviderAvailability({
  requiredProviderId: "proveedor-sintetico-d", now: NOW,
  observations: [{ providerId: "proveedor-sintetico-d", available: true, errorKind: "429", quota: { known: true, remaining: 5 } }]
});

invariant(quotaAllow.decision === "allow", "cuota conocida y remaining>0 ⇒ allow");
invariant(quotaWait.decision === "wait" && quotaWait.waitUntil === "2026-12-16T10:05:00.000Z" &&
  quotaWait.waitMs === 5 * 60 * 1000, "cooldown activo ⇒ wait exacto al timestamp observado");
invariant(quotaSwitch.decision === "switch" && quotaSwitch.providerId === "proveedor-sintetico-alt",
  "solo alternativas verificadas ⇒ switch");
invariant(quotaBlocked.decision === "blocked" && quotaBlocked.waitUntil === null && quotaBlocked.waitMs === null,
  "error 429 sin cooldown futuro ⇒ blocked sin espera fabricada");

// ---------------------------------------------------------------------------
// Salida
// ---------------------------------------------------------------------------

const summary = {
  nota: "Benchmark determinista con FIXTURES SINTÉTICOS; sin llamadas a proveedores ni consumo real. Las cifras son caracteres declarados y pares de concurrencia, NO tokens reales.",
  ciclos: {
    observed: observedCycle.status,
    bajoUmbral: boundaryCycle.status,
    conProgreso: progressCycle.status + " (repeatedWithProgress=" + progressCycle.repeatedWithProgress.length + ")",
    parcial: partialCycle.status,
    vacio: emptyCycle.status
  },
  presupuestos: {
    roles: AGENTS.length, niveles: TIERS.length,
    totalBaselineChars: baselineTotal,
    totalPlanificadoChars: plannedTotal,
    reduccionPct: budgetReductionPct
  },
  concurrencia: {
    agentes: WAVE_TASKS.length,
    paresNaive: naivePairCount,
    paresIndependientesPlanificados: wavePlan.independentPairs.length,
    paresSerializadosMismoMotor: wavePlan.serializedSameEnginePairs.length,
    etapas: wavePlan.stages.map((stage) => ({
      parallel: stage.parallel,
      grupos: stage.groups.map((group) => group.engine + "[" + group.agentIds.join(",") + "]")
    })),
    cicloRechazado: failedCycleCheck
  },
  cuota: {
    allow: quotaAllow.decision,
    wait: quotaWait.decision + " hasta " + quotaWait.waitUntil,
    switch: quotaSwitch.decision + " → " + quotaSwitch.providerId,
    blocked: quotaBlocked.decision
  },
  invariantesFallidas: failures.length
};

const asJson = process.argv.includes("--json");
if (asJson) {
  console.log(JSON.stringify({ summary, presupuestosPorRol: budgetRows }, null, 2));
} else {
  console.log("=== Benchmark adaptive-optimization (fixtures sintéticos, determinista) ===\n");
  console.log("1) Ciclos improductivos:");
  console.log("   observado=" + summary.ciclos.observed + " · bajo umbral=" + summary.ciclos.bajoUmbral +
    " · con progreso=" + summary.ciclos.conProgreso + " · parcial=" + summary.ciclos.parcial +
    " · vacío=" + summary.ciclos.vacio);
  console.log("2) Presupuestos (" + AGENTS.length + " roles × " + TIERS.length + " niveles):");
  console.log("   total baseline=" + baselineTotal + " chars → planificado=" + plannedTotal +
    " chars (−" + budgetReductionPct + "%); roles de evidencia protegidos en cápsulas base.");
  console.log("3) Concurrencia (" + WAVE_TASKS.length + " agentes):");
  console.log("   pares naive=" + naivePairCount + " → independientes=" +
    wavePlan.independentPairs.length + " · serializados mismo motor=" +
    wavePlan.serializedSameEnginePairs.length + " · ciclo rechazado=" + failedCycleCheck);
  for (const stage of summary.concurrencia.etapas) {
    console.log("   etapa parallel=" + stage.parallel + ": " + stage.grupos.join(" | "));
  }
  console.log("4) Cuota/cooldown: " + summary.cuota.allow + " · " + summary.cuota.wait +
    " · " + summary.cuota.switch + " · " + summary.cuota.blocked);
  console.log("\n" + summary.nota);
  console.log("Invariantes fallidas: " + failures.length);
  for (const failure of failures) console.log("  - " + failure);
}

rmSync(isolatedStateDir, { recursive: true, force: true });
if (failures.length > 0) {
  process.exitCode = 1;
}
