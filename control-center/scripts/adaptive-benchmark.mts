/**
 * Benchmark reproducible — Fase 9 (adaptive agent harness).
 *
 * Compara el modo tradicional con el adaptativo SOBRE MECANISMOS
 * DETERMINISTAS: prompts ensamblados por makeAgentPrompt con handoffs
 * sintéticos de tamaño realista y rosters derivados del planificador.
 *
 * NO ejecuta llamadas a proveedores ni consume cuota: los tokens reales de
 * proveedor quedan PENDIENTES de una certificación end-to-end autorizada.
 * Las métricas son caracteres de prompt y handoff (estimación declarada),
 * número de agentes convocados y olas efectivas.
 *
 * Uso: cd control-center && npx tsx scripts/adaptive-benchmark.mts [--json]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const isolatedStateDir = mkdtempSync(join(tmpdir(), "factory-adaptive-benchmark-"));
process.env.FACTORY_STATE_DIR = isolatedStateDir;

const { planTask } = await import("../src/api/task-planner.ts");
const { adaptiveRosterFromPlan, deriveWavePlan } = await import("../src/api/adaptive-harness.ts");
const { makeAgentPrompt } = await import("../src/api/execution.ts");
const { prepareHandoffOutput, requiresFullTeamInstructions } = await import("../src/api/orchestration.ts");
const typeModule = await import("../src/api/orchestration.ts");
type AgentResult = import("../src/api/orchestration.ts").AgentResult;

const TRADITIONAL = null;
const ADAPTIVE = { enabled: true, promptDedup: true, selectiveHandoffs: true, adaptiveRoster: true };

const SCENARIOS: Array<{ id: string; label: string; instruction: string }> = [
  { id: "A", label: "Consulta técnica sencilla", instruction: "Explica de qué trata este repositorio y qué stacks usa." },
  { id: "B", label: "Cambio visual pequeño", instruction: "Aumenta la letra del título de la página de inicio." },
  { id: "C", label: "Corrección funcional de un endpoint", instruction: "Corrige el endpoint de pólizas: la respuesta debe incluir el campo estado." },
  { id: "D", label: "Implementación de complejidad intermedia", instruction: "Desarrolla el módulo de facturación con su persistencia en la base de datos." },
  { id: "E", label: "Implementación de alto riesgo", instruction: "Refactoriza el proyecto completo de extremo a extremo." },
  { id: "F", label: "Ingeniería inversa", instruction: "Reconstruye el flujo del binario report.jar mediante ingeniería inversa." },
  { id: "J", label: "Selección manual: equipo completo explícito", instruction: "Convoca la participación obligatoria de los siete agentes para este análisis." }
];

/** Informe sintético con las secciones canónicas y tamaño realista. */
function syntheticReport(handoffId: string, agentId: string, targetChars: number): string {
  const verification = [
    "Comando: ./gradlew test --console=plain · workdir: raíz canónica · Código de salida: 0 · 42 pruebas, 0 fallos.",
    "Comando: mvn -B verify · Código de salida: 0."
  ].join("\n");
  const header = [
    handoffId,
    "- **Agente:** " + agentId + " · **Motor:** opencode · **Modelo:** opencode-go/glm-5.3-flash",
    "## RESUMEN EJECUTIVO",
    "Análisis y propuesta verificada con evidencia del proyecto real."
  ].join("\n");
  const sections = [
    "## HALLAZGOS CLAVE",
    "| 1 | Acoplamiento en el módulo de entrada | src/main/java/... | Media |",
    "| 2 | Prueba ausente para el caso límite | src/test/java/... | Alta |",
    "## VERIFICACIONES EJECUTADAS",
    verification,
    "## PRÓXIMOS PASOS",
    "- P1 — Cobertura restante del validador.",
    "- P2 — Documentar el contrato del endpoint."
  ].join("\n");
  const fillerLines: string[] = [];
  const filler = "Detalle de análisis con referencias a archivos, dependencias y evidencia comprobada del proyecto consumidor.";
  while (header.length + sections.length + fillerLines.join("\n").length < targetChars) fillerLines.push(filler);
  return [header, sections, "## ANÁLISIS EXTENSO", fillerLines.join("\n")].join("\n").slice(0, targetChars);
}

function agentInput(agentId: string) {
  return {
    id: "run-" + agentId, runId: "benchmark-run", agentId,
    engine: "opencode" as const, modelId: "opencode-go/glm-5.3-flash",
    permissionProfile: "read-only" as const, permissionMode: "automatic" as const,
    permissionReason: "benchmark", enabled: true
  };
}

function runSimulatedExecution(instruction: string, adaptive: typeof ADAPTIVE | null) {
  const plan = planTask(instruction);
  const roster = adaptive?.adaptiveRoster
    ? adaptiveRosterFromPlan(plan, instruction, requiresFullTeamInstructions(instruction)).agents
    : plan.recommendedAgents;
  const results: AgentResult[] = [];
  let promptChars = 0;
  let handoffChars = 0;
  for (const agentId of roster) {
    const handoffId = "HANDOFF-" + agentId.toUpperCase().replace(/-/g, "") + "-BENCH0001";
    const prompt = makeAgentPrompt(
      agentInput(agentId), instruction, "Instrucciones del rol " + agentId + " (cuerpo del .md del agente).",
      "CONTEXTO ESTRUCTURAL DEL BENCHMARK", [...results], handoffId, plan.changesExpected, "", adaptive
    );
    promptChars += prompt.length;
    handoffChars += [...results].reduce((total, item) => total + item.handoffOutput!.contentLength, 0);
    const report = syntheticReport(handoffId, agentId, 12000);
    results.push({
      agentRunId: "run-" + agentId, agentId, engine: "opencode" as const,
      modelId: "opencode-go/glm-5.3-flash", sessionId: "s-" + agentId,
      status: "succeeded" as const, startedAt: "2026-12-11T10:00:00.000Z",
      finishedAt: "2026-12-11T10:05:00.000Z", handoffId,
      output: report, handoffOutput: prepareHandoffOutput(report, handoffId)
    });
  }
  return {
    roster, waves: deriveWavePlan(roster).length,
    promptChars, handoffChars
  };
}

const asJson = process.argv.includes("--json");
const rows: Array<Record<string, unknown>> = [];
for (const scenario of SCENARIOS) {
  const traditional = runSimulatedExecution(scenario.instruction, TRADITIONAL);
  const adaptiveRun = runSimulatedExecution(scenario.instruction, ADAPTIVE);
  const promptDelta = traditional.promptChars > 0
    ? Math.round((1 - adaptiveRun.promptChars / traditional.promptChars) * 100) : 0;
  const rosterDelta = traditional.roster.length > 0
    ? Math.round((1 - adaptiveRun.roster.length / traditional.roster.length) * 100) : 0;
  rows.push({
    escenario: scenario.id + " · " + scenario.label,
    agentesTradicional: traditional.roster.length,
    agentesAdaptativo: adaptiveRun.roster.length,
    olasTradicional: traditional.waves,
    olasAdaptativo: adaptiveRun.waves,
    promptCharsTradicional: traditional.promptChars,
    promptCharsAdaptativo: adaptiveRun.promptChars,
    handoffCharsTradicional: traditional.handoffChars,
    handoffCharsAdaptativo: adaptiveRun.handoffChars,
    reduccionPromptPct: promptDelta,
    reduccionAgentesPct: rosterDelta
  });
}

const totals = rows.reduce((accumulator, row) => ({
  promptTradicional: accumulator.promptTradicional + (row.promptCharsTradicional as number),
  promptAdaptativo: accumulator.promptAdaptativo + (row.promptCharsAdaptativo as number),
  agentesTradicional: accumulator.agentesTradicional + (row.agentesTradicional as number),
  agentesAdaptativo: accumulator.agentesAdaptativo + (row.agentesAdaptativo as number)
}), { promptTradicional: 0, promptAdaptativo: 0, agentesTradicional: 0, agentesAdaptativo: 0 });

const summary = {
  nota: "ESTIMACIÓN determinista sobre prompts ensamblados; sin llamadas a proveedores. Tokens reales: certificación end-to-end pendiente de autorización.",
  escenarios: rows.length,
  reduccionPromptTotalPct: totals.promptTradicional > 0
    ? Math.round((1 - totals.promptAdaptativo / totals.promptTradicional) * 100) : 0,
  reduccionAgentesTotalPct: totals.agentesTradicional > 0
    ? Math.round((1 - totals.agentesAdaptativo / totals.agentesTradicional) * 100) : 0,
  totalPromptCharsTradicional: totals.promptTradicional,
  totalPromptCharsAdaptativo: totals.promptAdaptativo
};

if (asJson) {
  console.log(JSON.stringify({ summary, rows }, null, 2));
} else {
  console.log("=== Benchmark adaptativo vs tradicional (estimación determinista) ===\n");
  for (const row of rows) {
    console.log(row.escenario);
    console.log("  agentes: " + row.agentesTradicional + " → " + row.agentesAdaptativo +
      " · olas: " + row.olasTradicional + " → " + row.olasAdaptativo);
    console.log("  prompt (chars): " + row.promptCharsTradicional + " → " + row.promptCharsAdaptativo +
      " (−" + row.reduccionPromptPct + "%)");
    console.log("  handoff inyectado (chars): " + row.handoffCharsTradicional + " → " + row.handoffCharsAdaptativo);
    if (String(row.escenario).startsWith("J")) {
      console.log("  NOTA J: el roster tradicional IGNORA la petición explícita de equipo completo");
      console.log("  (recomienda 1 agente); el modo adaptativo la RESPETA con los 7 especialistas.");
      console.log("  El aumento de tamaño no es una regresión: es fidelidad a la selección explícita del usuario.");
    }
    console.log("");
  }
  console.log("TOTAL prompt chars: " + summary.totalPromptCharsTradicional + " → " +
    summary.totalPromptCharsAdaptativo + " (−" + summary.reduccionPromptTotalPct + "%)");
  console.log("TOTAL agentes convocados: " + totals.agentesTradicional + " → " +
    totals.agentesAdaptativo + " (−" + summary.reduccionAgentesTotalPct + "%)");
  console.log("TOTAL sin el escenario J (fidelidad, no optimización): tradicional " +
    (totals.promptTradicional - (rows.find(r => String(r.escenario).startsWith("J"))?.promptCharsTradicional as number ?? 0)) +
    " → adaptativo " + (totals.promptAdaptativo - (rows.find(r => String(r.escenario).startsWith("J"))?.promptCharsAdaptativo as number ?? 0)) + " chars de prompt");
  console.log("\n" + summary.nota);
}

rmSync(isolatedStateDir, { recursive: true, force: true });
