import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
// Helpers reales de la fábrica (Fase A): composición del prompt con contexto
// selectivo y reporte de selección. Benchmark DETERMINISTA: solo fixtures
// sintéticos en un directorio temporal; sin red, sin BD, sin inferencia.
import {composeNativeDelegationPrompt,NATIVE_ADAPTIVE_OPTIMIZATION_ENV,NATIVE_ADAPTIVE_PROMPT_MAX_CHARS_ENV} from "../runtime/optimization.mts";
import {buildSelectiveSkillContextReport} from "../../control-center/src/api/selective-context.js";

// Sufijo del contrato de handoff (ruta OpenCode), idéntico al del runtime.
const SUFFIX =
  "\n\nEntrega obligatoria: comienza tu respuesta EXACTAMENTE con este HANDOFF-ID (emitido por el runtime antes de tu ejecución; no inventes otro):\n" +
  "HANDOFF-TESTER-1A2B3C4D";
const PREFIX = "\n\nCONTEXTO SELECTIVO DE SKILLS (EVIDENCIA ÍNTEGRA CON PROCEDENCIA):\n";
const FILLER = "Línea de relleno número N con contenido extenso para la medición de caracteres del prompt completo.";

interface SyntheticSkill { id: string; name: string; description: string; headers: string[]; }

// Cinco skills sintéticas con tokens disjuntos para que la selección
// determinista sea demostrable (puntuación por id/name/description/headers).
const SKILLS: SyntheticSkill[] = [
  {id: "plan-arquitectura", name: "plan-arquitectura", description: "Planifica la arquitectura del sistema y el plan de implementación en fases.", headers: ["Arquitectura y plan de implementación", "Fases del plan"]},
  {id: "pruebas-verificacion", name: "pruebas-verificacion", description: "Ejecuta la batería de pruebas y la verificación del proyecto.", headers: ["Batería de pruebas", "Verificación"]},
  {id: "depuracion-fallos", name: "depuracion-fallos", description: "Depura el fallo reproducible con diagnóstico y evidencia.", headers: ["Depuración del fallo", "Diagnóstico"]},
  {id: "documentacion", name: "documentacion", description: "Redacta y actualiza la documentación del proyecto.", headers: ["Documentación"]},
  {id: "despliegue", name: "despliegue", description: "Publica el despliegue en la nube con reversión verificada.", headers: ["Despliegue en la nube"]}
];

function skillContent(skill: SyntheticSkill): string {
  const body = Array.from({length: 40}, (_, index) => FILLER.replace("número N", "número " + (index + 1))).join("\n");
  return [
    "---",
    "name: " + skill.name,
    "description: " + skill.description,
    "---",
    "",
    ...skill.headers.map((header, index) => (index === 0 ? "# " : "## ") + header),
    "",
    body,
    ""
  ].join("\n");
}

function writeSyntheticFactory(root: string): void {
  for (const skill of SKILLS) {
    const dir = join(root, "skills", skill.id);
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, "SKILL.md"), skillContent(skill), "utf8");
  }
}

interface CaseResult {
  case: string;
  agentId: string;
  baselineChars: number;
  optimizedChars: number;
  deltaChars: number;
  mode: string;
  fallback: boolean;
  selectedIds: string[];
  deduplicatedIds: string[];
  omittedByBudget: string[];
  sufijoPreservado: boolean;
  prefijoPresente: boolean;
  invariantsFailed: number;
  failures: string[];
}

function envOn(maxTotalChars?: number): Record<string, string> {
  const env: Record<string, string> = {[NATIVE_ADAPTIVE_OPTIMIZATION_ENV]: "1"};
  if (maxTotalChars !== undefined) env[NATIVE_ADAPTIVE_PROMPT_MAX_CHARS_ENV] = String(maxTotalChars);
  return env;
}

async function runCase(
  root: string,
  name: string,
  agentId: string,
  instructions: string,
  onEnv: Record<string, string>
): Promise<CaseResult> {
  const off = await composeNativeDelegationPrompt({instructions, suffix: SUFFIX, agentId, factoryRoot: root, env: {}});
  const on = await composeNativeDelegationPrompt({instructions, suffix: SUFFIX, agentId, factoryRoot: root, env: onEnv});
  const failures: string[] = [];
  const baseline = instructions + SUFFIX;
  const check = (ok: boolean, message: string): void => {
    if (!ok) failures.push(message);
  };
  // Invariante 1: flag OFF byte-idéntico al baseline (jamás se toca con flag apagado).
  check(off.prompt === baseline, "flag OFF no es byte-idéntico al baseline");
  check(off.optimization === null, "flag OFF debe devolver optimization null");
  const metrics = on.optimization;
  check(metrics !== null, "flag ON debe devolver métricas");
  let fallback = false;
  let mode = "";
  let selectedIds: string[] = [];
  let deduplicatedIds: string[] = [];
  let omittedByBudget: string[] = [];
  if (metrics) {
    fallback = metrics.fallback;
    mode = metrics.mode;
    selectedIds = metrics.selectedIds;
    deduplicatedIds = metrics.deduplicatedIds;
    omittedByBudget = metrics.omittedByBudget;
    // Invariante 2: fallback ⇒ prompt on === prompt off (el runtime conserva el original).
    if (fallback) check(on.prompt === off.prompt, "fallback pero el prompt cambió");
    else {
      // Invariante 3: selección ⇒ sufijo preservado al final y prefijo presente.
      check(on.prompt.endsWith(SUFFIX), "sufijo del handoff no preservado literalmente");
      check(on.prompt.startsWith(instructions + PREFIX), "prefijo del contexto selectivo ausente o mal posicionado");
    }
    // Invariante 4: los caracteres medidos coinciden con el prompt real.
    check(metrics.baselineChars === baseline.length, "baselineChars no coincide con len(instructions+suffix)");
    check(metrics.finalChars === on.prompt.length, "finalChars no coincide con len(prompt on)");
    check(metrics.deltaChars === on.prompt.length - baseline.length, "deltaChars incoherente");
    // Invariante 5: ninguna métrica contiene contenido crudo (instrucciones ni skills).
    const raw = JSON.stringify(metrics);
    check(!raw.includes(instructions), "las métricas contienen la instrucción cruda");
    check(!raw.includes("CONTENIDO ÍNTEGRO:"), "las métricas contienen contenido de skills");
  }
  return {
    case: name,
    agentId,
    baselineChars: off.prompt.length,
    optimizedChars: on.prompt.length,
    deltaChars: on.prompt.length - off.prompt.length,
    mode,
    fallback,
    selectedIds,
    deduplicatedIds,
    omittedByBudget,
    sufijoPreservado: on.prompt.endsWith(SUFFIX),
    prefijoPresente: on.prompt.includes(PREFIX),
    invariantsFailed: failures.length,
    failures
  };
}

async function main(): Promise<number> {
  const json = process.argv.includes("--json");
  const root = mkdtempSync(join(tmpdir(), "native-optimization-benchmark-"));
  let exitCode = 0;
  try {
    writeSyntheticFactory(root);
    // Comprobación previa: la selección determinista del fixture es demostrable.
    const smoke = await buildSelectiveSkillContextReport(root, "tester", "Depura el fallo con diagnóstico y ejecuta la batería de pruebas con verificación.");
    if (smoke.selection.mode !== "selected" || !smoke.selection.selected.length) {
      throw new Error("Fixture sintético sin selección demostrable: " + smoke.selection.reason);
    }
    const testerText = "Depura el fallo con diagnóstico y ejecuta la batería de pruebas con verificación.";
    const architectText = "Elabora el plan de arquitectura con las fases de implementación.";
    const deployContent = readFileSync(join(root, "skills", "despliegue", "SKILL.md"), "utf8");
    const cases: CaseResult[] = [];
    cases.push(await runCase(root, "selected_architect", "architect", architectText, envOn()));
    cases.push(await runCase(root, "selected_tester", "tester", testerText, envOn()));
    cases.push(await runCase(root, "fallback_sin_match", "tester", "Prepara un pastel de chocolate con nata.", envOn()));
    // Margen insuficiente: el tope deja menos margen que el prefijo ⇒ fallback honesto.
    const testerBaseline = testerText.length + SUFFIX.length;
    cases.push(await runCase(root, "fallback_margen", "tester", testerText, envOn(testerBaseline + PREFIX.length)));
    // Dedupe exacto vía prompt: la instrucción contiene ÍNTEGRO el contenido de una skill.
    cases.push(await runCase(root, "dedupe_exacto", "tester", deployContent + " Ejecuta el despliegue en la nube ahora.", envOn()));
    // Invariante unitario ADICIONAL del dedupe exacto vía buildSelectiveSkillContextReport:
    // existingText con UNA skill íntegra ⇒ dedupe parcial con el resto adjuntado.
    const partialExisting = testerText + SUFFIX + skillContent(SKILLS[1]!);
    const partial = await buildSelectiveSkillContextReport(root, "tester", testerText, {existingText: partialExisting});
    const partialOk = partial.selection.fallback === false &&
      (partial.deduplicatedSkillIds ?? []).includes("pruebas-verificacion") &&
      partial.context.includes("depuracion-fallos");
    const complete = await buildSelectiveSkillContextReport(root, "tester", testerText, {
      existingText: testerText + SUFFIX + skillContent(SKILLS[1]!) + skillContent(SKILLS[2]!)
    });
    const completeOk = complete.selection.fallback === true && complete.context === "" &&
      (complete.deduplicatedSkillIds ?? []).includes("pruebas-verificacion") &&
      (complete.deduplicatedSkillIds ?? []).includes("depuracion-fallos");
    const invariantsFailed = cases.reduce((acc, c) => acc + c.invariantsFailed, 0) +
      (partialOk ? 0 : 1) + (completeOk ? 0 : 1);
    const totals = {
      cases: cases.length,
      invariantsFailed,
      baselineChars: cases.reduce((acc, c) => acc + c.baselineChars, 0),
      optimizedChars: cases.reduce((acc, c) => acc + c.optimizedChars, 0),
      deltaChars: cases.reduce((acc, c) => acc + c.deltaChars, 0)
    };
    if (json) {
      console.log(JSON.stringify({
        deterministic: true,
        fixtures: "synthetic",
        inference: "none",
        cases: cases.map(c => ({...c, failures: undefined})),
        unitDedupeChecks: {partialDedupeOk: partialOk, completeDedupeOk: completeOk},
        totals,
        note: "Medición de caracteres del prompt completo sobre fixtures sintéticos; NO son tokens reales ni ahorros de inferencia medidos."
      }, null, 2));
    } else {
      console.log("Benchmark determinista de optimización nativa (fixtures sintéticos; sin inferencia).");
      for (const c of cases) {
        console.log(
          "· " + c.case + " [" + c.agentId + "] baseline=" + c.baselineChars +
          " optimizado=" + c.optimizedChars + " delta=" + c.deltaChars +
          " modo=" + c.mode + " fallback=" + String(c.fallback) +
          " skills=" + JSON.stringify(c.selectedIds) +
          " sufijoPreservado=" + String(c.sufijoPreservado) +
          " prefijoPresente=" + String(c.prefijoPresente));
      }
      console.log("Dedupe unitario: parcial=" + String(partialOk) + ", completo=" + String(completeOk));
      console.log("Invariantes fallidas: " + invariantsFailed);
      for (const c of cases) for (const failure of c.failures) console.log("  FALLO en " + c.case + ": " + failure);
      if (!partialOk) console.log("  FALLO: dedupe parcial unitario");
      if (!completeOk) console.log("  FALLO: dedupe completo unitario");
      console.log("Nota: medición de caracteres del prompt completo; NO son tokens reales ni ahorros de inferencia medidos.");
    }
    exitCode = invariantsFailed === 0 ? 0 : 1;
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
  return exitCode;
}

const code = await main();
process.exit(code);
