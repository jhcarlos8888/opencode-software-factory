import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Aislamiento de la base de datos ANTES de importar los módulos que abren el
// ledger (execution.ts lo hace de forma diferida vía import dinámico abajo).
const isolatedStateDir = mkdtempSync(join(tmpdir(), "factory-adaptive-optimization-test-"));
process.env.FACTORY_STATE_DIR = isolatedStateDir;

// Módulos puros: sin efectos sobre la base de datos, import estático seguro.
import {
  detectUnproductiveToolCycles, planAdaptiveBudget, planIndependentConcurrency,
  planWaveConcurrency, planProviderAvailability,
  ADAPTIVE_BUDGET_CAPS, ADAPTIVE_BUDGET_FLOORS, ADAPTIVE_MAX_REPORT_CHARS
} from "./adaptive-optimization.js";
import { trackCodeToolUsage, prepareHandoffOutput, MAX_HANDOFF_OUTPUT_CHARS } from "./orchestration.js";
import type { OpenCodeToolTelemetry, AgentResult } from "./orchestration.js";
import { resolveAdaptiveHarness } from "./adaptive-harness.js";
import type { AdaptiveHarnessProfile, AdaptiveTier } from "./adaptive-harness.js";

// ---------------------------------------------------------------------------
// Fixtures de telemetría sintética (vía trackCodeToolUsage: huellas reales)
// ---------------------------------------------------------------------------

function toolMessages(agent: string, tool: string, ids: string[], args: unknown[]): unknown[] {
  return ids.map((id, index) => ({
    agent,
    content: [{ type: "tool", name: tool, id, state: { input: args[index]!, status: "completed" } }]
  }));
}

// ---------------------------------------------------------------------------
// 1 · Ciclos improductivos
// ---------------------------------------------------------------------------

test("an identical-argument triple is an observed unproductive cycle with complete fingerprint evidence", () => {
  const telemetry = trackCodeToolUsage(toolMessages("tester", "edit", ["c1", "c2", "c3"], [
    { path: "/proyecto/archivo.ts", line: 7 },
    { path: "/proyecto/archivo.ts", line: 7 },
    { path: "/proyecto/archivo.ts", line: 7 }
  ]));
  const result = detectUnproductiveToolCycles(telemetry);
  assert.equal(result.status, "observed");
  assert.equal(result.signals.length, 1);
  const signal = result.signals[0]!;
  assert.equal(signal.key, "tester:edit");
  assert.equal(signal.agentId, "tester");
  assert.equal(signal.tool, "edit");
  assert.equal(signal.uniqueFingerprints, 1);
  assert.equal(signal.repeatedCalls, 2);
  assert.equal(signal.totalOccurrences, 3);
  assert.equal(signal.fingerprints.length, 1);
  assert.ok(signal.evidence.length > 0);
  assert.ok(signal.message.includes("tester"));
  assert.ok(signal.message.includes("edit"));
  assert.equal(result.coverage.assessedKeys, 1);
  assert.deepEqual(result.coverage.unknownKeys, []);
  assert.deepEqual(result.unknownReasons, []);
});

test("threshold boundary: two identical calls are not enough by default, but are with minRepeatedCalls=2", () => {
  const telemetry = trackCodeToolUsage(toolMessages("tester", "edit", ["c1", "c2"], [
    { path: "/a.ts" }, { path: "/a.ts" }
  ]));
  assert.equal(detectUnproductiveToolCycles(telemetry).status, "no-evidence");
  const withThreshold2 = detectUnproductiveToolCycles(telemetry, { minRepeatedCalls: 2 });
  assert.equal(withThreshold2.status, "observed");
  assert.equal(withThreshold2.signals[0]!.totalOccurrences, 2);
});

test("invalid minRepeatedCalls throws RangeError", () => {
  const telemetry = trackCodeToolUsage([]);
  assert.throws(() => detectUnproductiveToolCycles(telemetry, { minRepeatedCalls: 1 }), RangeError);
  assert.throws(() => detectUnproductiveToolCycles(telemetry, { minRepeatedCalls: 2.5 }), RangeError);
  assert.throws(() => detectUnproductiveToolCycles(telemetry, { minRepeatedCalls: Number.NaN }), RangeError);
});

test("repeated arguments with progress are reported separately and never claimed as cycles", () => {
  const telemetry = trackCodeToolUsage(toolMessages("tester", "edit", ["c1", "c2", "c3"], [
    { path: "/a.ts" }, { path: "/a.ts" }, { path: "/b.ts" }
  ]));
  const result = detectUnproductiveToolCycles(telemetry);
  assert.equal(result.status, "no-evidence");
  assert.deepEqual(result.signals, []);
  assert.equal(result.repeatedWithProgress.length, 1);
  const info = result.repeatedWithProgress[0]!;
  assert.equal(info.key, "tester:edit");
  assert.equal(info.uniqueFingerprints, 2);
  assert.equal(info.repeatedCalls, 1);
  assert.ok(info.message.includes("progreso") || info.message.includes("NO se afirma ciclo"));
});

test("empty, missing and partial telemetry are unknown and never reported as no-evidence", () => {
  const empty = detectUnproductiveToolCycles(trackCodeToolUsage([]));
  assert.equal(empty.status, "unknown");
  assert.ok(empty.unknownReasons.length > 0);

  const missing = detectUnproductiveToolCycles(null);
  assert.equal(missing.status, "unknown");
  assert.ok(missing.unknownReasons[0]!.includes("ausente"));

  // Parcial: llamada sin resultado ⇒ missing_telemetry ⇒ unknown.
  const partialPayload = [{
    agent: "tester",
    content: [{ type: "tool", name: "read", id: "x1", state: { input: { file: "/a.ts" } } }]
  }];
  const partial = detectUnproductiveToolCycles(trackCodeToolUsage(partialPayload));
  assert.equal(partial.status, "unknown");
  assert.ok(partial.unknownReasons.some((reason) => reason.includes("tester:read")));
  assert.deepEqual(partial.coverage.unknownKeys, ["tester:read"]);

  // Una clave completa no salva a otra sin evidencia: la telemetría global
  // completa con missing_telemetry marcado también se reporta desconocida.
  const mixed: OpenCodeToolTelemetry = {
    ...trackCodeToolUsage(toolMessages("tester", "edit", ["c1", "c2", "c3"], [
      { path: "/a.ts" }, { path: "/a.ts" }, { path: "/a.ts" }
    ])),
    missing_telemetry: { "tester:edit": true }
  };
  const forced = detectUnproductiveToolCycles(mixed);
  assert.equal(forced.status, "unknown");
  assert.deepEqual(forced.signals, []);
});

test("signals never leak raw arguments", () => {
  const secretPath = "/proyecto/argumento-secreto-unitario-9f3a.ts";
  const result = detectUnproductiveToolCycles(trackCodeToolUsage(
    toolMessages("tester", "edit", ["c1", "c2", "c3"], [{ path: secretPath }, { path: secretPath }, { path: secretPath }])
  ));
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("argumento-secreto-unitario-9f3a"), "la huella no debe revelar el argumento");
  assert.ok(!serialized.includes("path"), "sin claves de argumento crudo");
});

// ---------------------------------------------------------------------------
// 2 · Presupuestos adaptativos
// ---------------------------------------------------------------------------

const AGENTS = ["architect", "build", "implementer", "reviewer", "tester", "reverse", "cloud-arbiter"];
const EVIDENCE_ROLES = ["tester", "reviewer", "cloud-arbiter"];
const TIERS: AdaptiveTier[] = [1, 2, 3, 4];

test("budget caps, floors and report limit match the certified invariants", () => {
  assert.deepEqual(ADAPTIVE_BUDGET_CAPS, {
    totalBudget: 6000, verificationBudget: 2400, sectionBudget: 1200, fallbackBudget: 2600
  });
  assert.deepEqual(ADAPTIVE_BUDGET_FLOORS, {
    totalBudget: 3600, verificationBudget: 1600, sectionBudget: 800, fallbackBudget: 1600
  });
  assert.equal(ADAPTIVE_MAX_REPORT_CHARS, 48000);
  assert.equal(MAX_HANDOFF_OUTPUT_CHARS, 48000);
});

test("all roles across all tiers stay within floors..caps with integer values", () => {
  for (const agentId of AGENTS) {
    for (const tier of TIERS) {
      const plan = planAdaptiveBudget({ agentId, tier });
      assert.equal(plan.agentId, agentId);
      assert.equal(plan.tier, tier);
      assert.equal(plan.withinBaselineCaps, true);
      assert.equal(plan.maxReportChars, 48000);
      assert.ok(plan.maxReportChars <= 48000, "el límite de informe nunca supera 48000");
      for (const key of ["totalBudget", "verificationBudget", "sectionBudget", "fallbackBudget"] as const) {
        const value = plan.selectiveHandoff[key];
        assert.ok(Number.isInteger(value), key + " entero para " + agentId + "/" + tier);
        assert.ok(value >= ADAPTIVE_BUDGET_FLOORS[key], key + " >= suelo para " + agentId + "/" + tier);
        assert.ok(value <= ADAPTIVE_BUDGET_CAPS[key], key + " <= cápsula para " + agentId + "/" + tier);
      }
      assert.ok(plan.rationale.includes(agentId) && plan.rationale.includes(String(tier)));
    }
  }
});

test("evidence-critical roles keep the certified verification/section/fallback/total budgets at every tier", () => {
  for (const agentId of EVIDENCE_ROLES) {
    for (const tier of TIERS) {
      const plan = planAdaptiveBudget({ agentId, tier });
      assert.deepEqual(plan.selectiveHandoff, {
        totalBudget: 6000, verificationBudget: 2400, sectionBudget: 1200, fallbackBudget: 2600
      });
    }
  }
});

test("non-evidence roles follow the tier-specific scale, capped at tier 4", () => {
  const expected: Record<AdaptiveTier, { totalBudget: number; verificationBudget: number; sectionBudget: number; fallbackBudget: number }> = {
    1: { totalBudget: 3600, verificationBudget: 1600, sectionBudget: 800, fallbackBudget: 1600 },
    2: { totalBudget: 4200, verificationBudget: 1800, sectionBudget: 900, fallbackBudget: 1800 },
    3: { totalBudget: 5400, verificationBudget: 2000, sectionBudget: 1100, fallbackBudget: 2400 },
    4: { totalBudget: 6000, verificationBudget: 2400, sectionBudget: 1200, fallbackBudget: 2600 }
  };
  for (const agentId of ["architect", "build", "implementer", "reverse"]) {
    for (const tier of TIERS) {
      assert.deepEqual(planAdaptiveBudget({ agentId, tier }).selectiveHandoff, expected[tier]);
    }
  }
});

test("budget planning is deterministic and validates its input strictly", () => {
  const plan = planAdaptiveBudget({ agentId: "tester", tier: 3, changesExpected: true });
  assert.deepEqual(planAdaptiveBudget({ agentId: "tester", tier: 3, changesExpected: true }), plan);
  assert.throws(() => planAdaptiveBudget({ agentId: "", tier: 2 }), RangeError);
  assert.throws(() => planAdaptiveBudget({ agentId: "tester", tier: 5 as AdaptiveTier }), RangeError);
  assert.throws(() => planAdaptiveBudget({ agentId: "tester", tier: 0 as AdaptiveTier }), RangeError);
});

// ---------------------------------------------------------------------------
// 3 · Concurrencia por olas
// ---------------------------------------------------------------------------

test("independent cross-engine tasks land in one parallel stage with an independent pair", () => {
  const plan = planIndependentConcurrency([
    { agentId: "a", engine: "claude" },
    { agentId: "b", engine: "opencode" }
  ]);
  assert.equal(plan.stages.length, 1);
  const stage = plan.stages[0]!;
  assert.equal(stage.parallel, true);
  assert.deepEqual(stage.groups.map((group) => group.engine), ["claude", "opencode"]);
  assert.deepEqual(stage.groups[0]!.agentIds, ["a"]);
  assert.deepEqual(stage.groups[1]!.agentIds, ["b"]);
  assert.deepEqual(plan.independentPairs, [["a", "b"]]);
  assert.deepEqual(plan.serializedSameEnginePairs, []);
});

test("same-engine tasks stay serialized in a single ordered group", () => {
  const plan = planIndependentConcurrency([
    { agentId: "a", engine: "claude" },
    { agentId: "b", engine: "claude" },
    { agentId: "c", engine: "claude" }
  ]);
  assert.equal(plan.stages.length, 1);
  assert.equal(plan.stages[0]!.parallel, false);
  assert.deepEqual(plan.stages[0]!.groups, [{ engine: "claude", agentIds: ["a", "b", "c"] }]);
  assert.deepEqual(plan.serializedSameEnginePairs, [["a", "b"], ["a", "c"], ["b", "c"]]);
  assert.deepEqual(plan.independentPairs, []);
});

test("dependencies push the dependent task to a later stage and never pair related tasks", () => {
  const plan = planIndependentConcurrency([
    { agentId: "architect", engine: "claude" },
    { agentId: "tester", engine: "opencode", dependsOn: ["architect"] },
    { agentId: "build", engine: "claude" }
  ]);
  assert.equal(plan.stages.length, 2);
  assert.deepEqual(plan.stages[0]!.groups[0]!.agentIds, ["architect", "build"]);
  assert.deepEqual(plan.stages[1]!.groups[0]!.agentIds, ["tester"]);
  assert.deepEqual(plan.independentPairs, []);
  assert.deepEqual(plan.serializedSameEnginePairs, [["architect", "build"]]);
});

test("dependency cycles, unknown dependencies and duplicate agents fail closed", () => {
  assert.throws(() => planIndependentConcurrency([
    { agentId: "a", engine: "claude", dependsOn: ["b"] },
    { agentId: "b", engine: "opencode", dependsOn: ["a"] }
  ]), RangeError);
  assert.throws(() => planIndependentConcurrency([
    { agentId: "a", engine: "claude", dependsOn: ["fantasma"] }
  ]), RangeError);
  assert.throws(() => planIndependentConcurrency([
    { agentId: "a", engine: "claude" },
    { agentId: "a", engine: "opencode" }
  ]), RangeError);
  assert.throws(() => planIndependentConcurrency([
    { agentId: "a", engine: "claude", dependsOn: ["a"] }
  ]), RangeError);
});

test("wave wrapper carries the waveId and delegates to the same plan", () => {
  const plan = planWaveConcurrency("04 · EJECUCIÓN DE PRUEBAS", [
    { agentId: "tester", engine: "claude" },
    { agentId: "reverse", engine: "opencode" }
  ]);
  assert.equal(plan.waveId, "04 · EJECUCIÓN DE PRUEBAS");
  assert.equal(plan.stages.length, 1);
  assert.equal(plan.stages[0]!.parallel, true);
  assert.deepEqual(plan.independentPairs, [["tester", "reverse"]]);
  assert.throws(() => planWaveConcurrency("", [{ agentId: "a", engine: "claude" }]), RangeError);
});

test("claude is ordered before opencode and unknown engines append deterministically", () => {
  const plan = planIndependentConcurrency([
    { agentId: "x1", engine: "zeta" },
    { agentId: "t1", engine: "opencode" },
    { agentId: "c1", engine: "claude" },
    { agentId: "x2", engine: "zeta" }
  ]);
  assert.deepEqual(plan.stages[0]!.groups.map((group) => group.engine), ["claude", "opencode", "zeta"]);
  assert.deepEqual(plan.stages[0]!.groups[2]!.agentIds, ["x1", "x2"]);
  // El orden de agentes conserva el orden de entrada dentro de cada motor.
  const manual = planIndependentConcurrency([
    { agentId: "t1", engine: "opencode" },
    { agentId: "c1", engine: "claude" }
  ]);
  assert.deepEqual(manual.stages[0]!.groups.map((group) => group.engine), ["claude", "opencode"]);
});

test("a repeated engine in engineOrder is deduplicated: one group, never duplicated pairs", () => {
  // Un solo agente con engineOrder que repite su motor: una etapa, un grupo,
  // serializado (parallel=false) y sin pares de ningún tipo.
  const single = planIndependentConcurrency(
    [{ agentId: "a", engine: "claude" }],
    { engineOrder: ["claude", "claude"] }
  );
  assert.equal(single.stages.length, 1);
  assert.equal(single.stages[0]!.parallel, false);
  assert.deepEqual(single.stages[0]!.groups, [{ engine: "claude", agentIds: ["a"] }]);
  assert.deepEqual(single.independentPairs, []);
  assert.deepEqual(single.serializedSameEnginePairs, []);

  // Dos motores con uno repetido en engineOrder: exactamente un grupo por
  // motor, en el orden de primera aparición, sin pares duplicados.
  const repeated = planIndependentConcurrency(
    [
      { agentId: "c1", engine: "claude" },
      { agentId: "o1", engine: "opencode" }
    ],
    { engineOrder: ["claude", "opencode", "claude"] }
  );
  assert.equal(repeated.stages.length, 1);
  assert.equal(repeated.stages[0]!.parallel, true);
  assert.deepEqual(repeated.stages[0]!.groups, [
    { engine: "claude", agentIds: ["c1"] },
    { engine: "opencode", agentIds: ["o1"] }
  ]);
  assert.deepEqual(repeated.independentPairs, [["c1", "o1"]]);
  assert.deepEqual(repeated.serializedSameEnginePairs, []);
});

// ---------------------------------------------------------------------------
// 4 · Cuota/cooldown fail-closed
// ---------------------------------------------------------------------------

const NOW = "2026-12-16T10:00:00.000Z";

test("explicit availability with known positive remaining quota allows", () => {
  const plan = planProviderAvailability({
    requiredProviderId: "opencode-go",
    now: NOW,
    observations: [{ providerId: "opencode-go", available: true, quota: { known: true, remaining: 42, limit: 100 } }]
  });
  assert.equal(plan.decision, "allow");
  assert.equal(plan.providerId, "opencode-go");
  assert.equal(plan.waitUntil, null);
  assert.equal(plan.waitMs, null);
  assert.equal(plan.evaluatedProviders[0]!.status, "available");
});

test("missing observation, unknown quota, zero and negative remaining never allow", () => {
  const missing = planProviderAvailability({ requiredProviderId: "x", now: NOW, observations: [] });
  assert.equal(missing.decision, "blocked");
  assert.equal(missing.waitUntil, null);
  assert.equal(missing.waitMs, null);

  const unknownQuota = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{ providerId: "x", available: true, quota: { known: false, remaining: 10 } }]
  });
  assert.equal(unknownQuota.decision, "blocked");
  assert.equal(unknownQuota.evaluatedProviders[0]!.status, "unknown");

  const missingQuotaField = planProviderAvailability({
    requiredProviderId: "x", now: NOW, observations: [{ providerId: "x", available: true }]
  });
  assert.equal(missingQuotaField.decision, "blocked");

  for (const remaining of [0, -3]) {
    const exhausted = planProviderAvailability({
      requiredProviderId: "x", now: NOW,
      observations: [{ providerId: "x", available: true, quota: { known: true, remaining } }]
    });
    assert.equal(exhausted.decision, "blocked", "remaining " + remaining + " no permite");
    assert.equal(exhausted.evaluatedProviders[0]!.status, "exhausted");
  }
  // NaN no es evidencia suficiente para afirmar agotamiento: fail-closed unknown.
  const nanRemaining = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{ providerId: "x", available: true, quota: { known: true, remaining: Number.NaN } }]
  });
  assert.equal(nanRemaining.decision, "blocked");
  assert.equal(nanRemaining.evaluatedProviders[0]!.status, "unknown");
});

test("active cooldown produces an exact wait without fabricated deadlines", () => {
  const plan = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{
      providerId: "x", available: true, cooldownUntil: "2026-12-16T10:05:30.000Z",
      quota: { known: true, remaining: 5 }
    }]
  });
  assert.equal(plan.decision, "wait");
  assert.equal(plan.waitUntil, "2026-12-16T10:05:30.000Z");
  assert.equal(plan.waitMs, 5 * 60 * 1000 + 30 * 1000);
});

test("expired cooldown with valid quota allows; invalid cooldown never allows", () => {
  const expired = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{
      providerId: "x", available: true, cooldownUntil: "2026-12-16T09:00:00.000Z",
      quota: { known: true, remaining: 7 }
    }]
  });
  assert.equal(expired.decision, "allow");

  const invalid = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{ providerId: "x", available: true, cooldownUntil: "ayer por la tarde", quota: { known: true, remaining: 7 } }]
  });
  assert.equal(invalid.decision, "blocked");
  assert.equal(invalid.evaluatedProviders[0]!.status, "unknown");
});

test("switch happens only to a strictly verified available alternative", () => {
  const verified = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [
      { providerId: "x", available: false, quota: { known: true, remaining: 0 } },
      { providerId: "alt", available: true, quota: { known: true, remaining: 9 } }
    ],
    preferredAlternatives: ["alt"]
  });
  assert.equal(verified.decision, "switch");
  assert.equal(verified.providerId, "alt");

  const unverified = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [
      { providerId: "x", available: false },
      { providerId: "alt", available: true }
    ],
    preferredAlternatives: ["alt"]
  });
  assert.equal(unverified.decision, "blocked");
  assert.notEqual(unverified.providerId, "alt");

  const claimedOnly = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{ providerId: "x", available: false }],
    preferredAlternatives: ["fantasma"]
  });
  assert.equal(claimedOnly.decision, "blocked");
});

test("duplicate observations fail closed; invalid now throws", () => {
  const duplicated = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [
      { providerId: "x", available: true, quota: { known: true, remaining: 5 } },
      { providerId: "x", available: true, quota: { known: true, remaining: 5 } }
    ]
  });
  assert.equal(duplicated.decision, "blocked");
  assert.equal(duplicated.evaluatedProviders[0]!.status, "unknown");

  assert.throws(() => planProviderAvailability({
    requiredProviderId: "x", now: "no-es-fecha",
    observations: [{ providerId: "x", available: true, quota: { known: true, remaining: 5 } }]
  }), RangeError);
});

test("quota/rate-limit errors block without cooldown and never fabricate waits", () => {
  for (const errorKind of ["429", "quota_exceeded", "Rate Limit", "RATE_LIMITED"]) {
    const plan = planProviderAvailability({
      requiredProviderId: "x", now: NOW,
      observations: [{ providerId: "x", available: true, errorKind, quota: { known: true, remaining: 5 } }]
    });
    assert.equal(plan.decision, "blocked", "errorKind " + errorKind);
    assert.equal(plan.evaluatedProviders[0]!.status, "exhausted");
    assert.equal(plan.waitUntil, null);
    assert.equal(plan.waitMs, null);
  }
});

test("invalid resetAt is unknown; valid past resetAt with exhausted quota is exhausted", () => {
  const invalidReset = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{ providerId: "x", available: true, quota: { known: true, remaining: 5, resetAt: "mañana" } }]
  });
  assert.equal(invalidReset.evaluatedProviders[0]!.status, "unknown");
  assert.equal(invalidReset.decision, "blocked");

  const exhaustedReset = planProviderAvailability({
    requiredProviderId: "x", now: NOW,
    observations: [{ providerId: "x", available: true, quota: { known: true, remaining: 0, resetAt: "2026-12-16T09:00:00.000Z" } }]
  });
  assert.equal(exhaustedReset.evaluatedProviders[0]!.status, "exhausted");
  assert.equal(exhaustedReset.decision, "blocked");
});

// ---------------------------------------------------------------------------
// 5 · Integración (opt-in; comportamiento por defecto intacto)
// ---------------------------------------------------------------------------

test("resolveAdaptiveHarness mirrors enabled into adaptiveOptimization", () => {
  const neutralEnv: Record<string, string | undefined> = {};
  assert.equal(resolveAdaptiveHarness(undefined, neutralEnv).adaptiveOptimization, false);
  assert.equal(resolveAdaptiveHarness(true, neutralEnv).adaptiveOptimization, true);
  assert.equal(resolveAdaptiveHarness(false, neutralEnv).adaptiveOptimization, false);
});

// Carga diferida de execution.ts: la base de datos se crea en el directorio
// aislado declarado al inicio del fichero (mismo patrón que adaptive-harness.test.ts).
type MakeAgentPrompt = typeof import("./execution.js").makeAgentPrompt;
let makeAgentPrompt: MakeAgentPrompt | null = null;
async function loadMakeAgentPrompt(): Promise<MakeAgentPrompt> {
  makeAgentPrompt ??= (await import("./execution.js")).makeAgentPrompt;
  return makeAgentPrompt;
}

function agentInput(agentId: string): Parameters<MakeAgentPrompt>[0] {
  return {
    id: "agent-run-" + agentId, runId: "run-optimization-test", agentId,
    engine: "opencode", modelId: "opencode-go/glm-5.3-flash",
    permissionProfile: "read-only", permissionMode: "automatic",
    permissionReason: "prueba", enabled: true
  };
}

function succeededResult(agentId: string, content: string, handoffId: string): AgentResult {
  return {
    agentRunId: "agent-run-" + agentId, agentId, engine: "opencode",
    modelId: "opencode-go/glm-5.3-flash", sessionId: "session-" + agentId,
    status: "succeeded", startedAt: "2026-12-16T10:00:00.000Z",
    finishedAt: "2026-12-16T10:05:00.000Z", handoffId,
    output: content, handoffOutput: prepareHandoffOutput(content, handoffId)
  };
}

const OPTIMIZED_REPORT = [
  "HANDOFF-TESTER-OPTTEST01",
  "## RESUMEN EJECUTIVO",
  "Se corrigió el endpoint y se ejecutó la batería real.",
  "## VERIFICACIONES EJECUTADAS",
  "Comando: ./gradlew test --console=plain · Código de salida: 0 · 42 pruebas, 0 fallos.",
  "## HALLAZGOS CLAVE",
  "| 1 | Validación duplicada | src/main/java | Media |",
  "## PRÓXIMOS PASOS",
  "- P1 — Cobertura restante."
].concat(Array.from({ length: 260 }, (_, index) => "Detalle de análisis optimizado número " + index + ".")).join("\n");

const PREVIOUS_OPTIMIZED = succeededResult("tester", OPTIMIZED_REPORT, "HANDOFF-TESTER-OPTTEST01");
const ADAPTIVE_BASE: AdaptiveHarnessProfile = {
  enabled: true, promptDedup: true, selectiveHandoffs: true, adaptiveRoster: true
};
const ROLE_TEXT = "Instrucción exclusiva del rol de prueba: OPTIMIZATION-ROLE-MARKER-5b2c.";

test("adaptiveOptimization enabled keeps original integrity evidence and renders a selective view (tester)", async () => {
  const promptFn = await loadMakeAgentPrompt();
  const optimized: AdaptiveHarnessProfile = { ...ADAPTIVE_BASE, adaptiveOptimization: true };
  const prompt = promptFn(
    agentInput("tester"), "Objetivo de prueba", ROLE_TEXT, "CONTEXTO",
    [PREVIOUS_OPTIMIZED], "HANDOFF-T-OPTTEST", false, "", optimized
  );
  const original = PREVIOUS_OPTIMIZED.handoffOutput!;
  // La vista selectiva conserva la procedencia del ORIGINAL.
  assert.ok(prompt.includes("SHA-256 del original: " + original.sha256));
  assert.ok(prompt.includes(String(original.contentLength)));
  assert.match(prompt, /EXTRACTO DETERMINISTA — NO es el informe íntegro/);
  assert.ok(prompt.includes("[VERIFICACIONES EJECUTADAS]"));
  assert.ok(prompt.includes("Código de salida: 0"));
  // El contenido íntegro no viaja en el prompt optimizado.
  assert.ok(!prompt.includes("Detalle de análisis optimizado número 200"));
  // El rol crítico de evidencia (tester) recibe las cápsulas base completas.
  assert.ok(!prompt.includes("SIN HANDOFF VÁLIDO"));
});

test("adaptiveOptimization enabled renders the selective view for non-evidence roles (implementer)", async () => {
  const promptFn = await loadMakeAgentPrompt();
  const optimized: AdaptiveHarnessProfile = { ...ADAPTIVE_BASE, adaptiveOptimization: true };
  const prompt = promptFn(
    agentInput("implementer"), "Objetivo de prueba", ROLE_TEXT, "CONTEXTO",
    [PREVIOUS_OPTIMIZED], "HANDOFF-I-OPTTEST", true, "", optimized
  );
  assert.match(prompt, /EXTRACTO DETERMINISTA — NO es el informe íntegro/);
  assert.ok(prompt.includes("SHA-256 del original: " + PREVIOUS_OPTIMIZED.handoffOutput!.sha256));
  assert.ok(!prompt.includes("Detalle de análisis optimizado número 200"));
});

test("with the flag omitted the prompt is byte-identical to the previous behaviour", async () => {
  const promptFn = await loadMakeAgentPrompt();
  const withFlag = promptFn(
    agentInput("architect"), "Objetivo", ROLE_TEXT, "CONTEXTO",
    [PREVIOUS_OPTIMIZED], "HANDOFF-A-OPTTEST", false, "", { ...ADAPTIVE_BASE, adaptiveOptimization: true }
  );
  const withoutFlag = promptFn(
    agentInput("architect"), "Objetivo", ROLE_TEXT, "CONTEXTO",
    [PREVIOUS_OPTIMIZED], "HANDOFF-A-OPTTEST", false, "", ADAPTIVE_BASE
  );
  const explicitFalse = promptFn(
    agentInput("architect"), "Objetivo", ROLE_TEXT, "CONTEXTO",
    [PREVIOUS_OPTIMIZED], "HANDOFF-A-OPTTEST", false, "", { ...ADAPTIVE_BASE, adaptiveOptimization: false }
  );
  // Nivel por defecto (4) y rol no crítico ⇒ cápsulas exactas ⇒ la vista con
  // planificador coincide con la vista por defecto; sin marca no cambia nada.
  assert.equal(withFlag, withoutFlag);
  assert.equal(withoutFlag, explicitFalse);
  // La vista sigue siendo selectiva (nivel 4, handoff grande).
  assert.match(withoutFlag, /EXTRACTO DETERMINISTA — NO es el informe íntegro/);
});
