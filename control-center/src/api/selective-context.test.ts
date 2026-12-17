import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// Aislamiento de la base de datos antes de importar los módulos de la API.
const isolatedStateDir = mkdtempSync(join(tmpdir(), "factory-selective-context-test-"));
process.env.FACTORY_STATE_DIR = isolatedStateDir;

import {
  buildSelectiveSkillContext,
  buildSelectiveSkillContextReport,
  countLines,
  extractHeaders,
  loadSkillCatalog,
  selectSkillsForRoleAndTask,
  sha256Hex,
  type SkillCatalogEntry
} from "./selective-context.js";
import { resolveAdaptiveHarness } from "./adaptive-harness.js";
// NOTA de aislamiento: `./execution.js` arrastra `database.js`, que abre/migra
// la BD al importarse. ESM evalúa los imports estáticos ANTES del cuerpo del
// módulo, así que este import es DINÁMICO y ocurre DESPUÉS del bloque que fija
// FACTORY_STATE_DIR (más arriba) para no tocar la BD canónica.
import type { AgentResult } from "./orchestration.js";
import type { AdaptiveHarnessProfile } from "./adaptive-harness.js";

const { makeAgentPrompt } = await import("./execution.js");

const LONG_CONTENT = [
  "---",
  "name: test-and-repair",
  "description: Repara el sistema de construcción del proyecto, ejecuta las verificaciones de tests y corrige fallos con evidencia real.",
  "---",
  "",
  "# Reparación de la batería de tests",
  "",
  "## Objetivo",
  "",
  "Cerrar el ciclo ejecutar, leer el fallo, corregir y volver a ejecutar con evidencia real del proyecto."
].concat(
  Array.from({ length: 54 }, (_, index) =>
    `Línea de relleno número ${index + 1} con contenido extenso para superar cualquier recorte arbitrario.`),
  ["", "## Límite de intentos", "", "Tres intentos por defecto; si el error se repite, cambia de hipótesis.", ""]
).join("\n") + "\n";

function entry(id: string, name: string, description: string, content: string): SkillCatalogEntry {
  return {
    id,
    path: `.opencode/skills/${id}/SKILL.md`,
    name,
    description,
    content,
    sha256: sha256Hex(content),
    lineCount: countLines(content)
  };
}

function basicCatalog(): SkillCatalogEntry[] {
  return [
    entry("test-and-repair", "test-and-repair",
      "Repara el sistema de construcción del proyecto, ejecuta las verificaciones de tests y corrige fallos con evidencia real.",
      LONG_CONTENT),
    entry("deploy-cloud", "deploy-cloud",
      "Publica la aplicación en la nube con despliegues reversibles y verificación posterior.",
      "# Despliegue en la nube\n\n## Procedimiento\n\nComprueba el estado del despliegue antes de publicar.\n"),
    entry("docs-writer", "docs-writer",
      "Redacta y actualiza la documentación del proyecto en los ficheros previstos.",
      "# Documentación\n\n## Estilo\n\nEscribe en español claro con evidencia y límites explícitos.\n")
  ];
}

// ---------------------------------------------------------------------------
// Selección determinista
// ---------------------------------------------------------------------------

test("selects by role and task with full intact content and verifiable provenance", () => {
  const catalog = basicCatalog();
  const task = "Ejecuta la batería de tests y corrige el build roto del proyecto.";
  const selection = selectSkillsForRoleAndTask(catalog, "implementer", task);
  assert.equal(selection.mode, "selected");
  assert.equal(selection.fallback, false);
  assert.equal(selection.role, "implementer");
  assert.equal(selection.taskSha256, createHash("sha256").update(task, "utf8").digest("hex"));
  assert.ok(selection.taskSha256);
  assert.ok(selection.selected.some((skill) => skill.id === "test-and-repair"));
  const selected = selection.selected.find((skill) => skill.id === "test-and-repair")!;
  // Contenido íntegro: exactamente el texto original, sin recortes.
  assert.equal(selected.content, LONG_CONTENT);
  assert.ok(selected.content.length > 120);
  assert.ok(selected.content.split("\n").length > 50);
  assert.ok(selected.content.includes("## Objetivo"));
  assert.ok(selected.content.includes("## Límite de intentos"));
  assert.equal(selected.lineStart, 1);
  assert.equal(selected.lineEnd, selected.lineCount);
  assert.equal(selected.sha256, createHash("sha256").update(LONG_CONTENT, "utf8").digest("hex"));
  // Referencias de TODO el catálogo, sin contenido adjunto.
  assert.deepEqual(selection.references.map((reference) => reference.id),
    ["test-and-repair", "docs-writer", "deploy-cloud"]);
  for (const reference of selection.references) {
    assert.ok(reference.sha256);
    assert.ok(reference.lineCount > 0);
    assert.ok(!("content" in reference));
  }
});

test("selection is deterministic across repeated calls", () => {
  const catalog = basicCatalog();
  const task = "Corrige el build y vuelve a ejecutar los tests del proyecto.";
  const first = selectSkillsForRoleAndTask(catalog, "tester", task);
  const second = selectSkillsForRoleAndTask(catalog, "tester", task);
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
});

test("attaches at most three skills", () => {
  const strong = (id: string, token: string, fill: string): SkillCatalogEntry =>
    entry(id, id, `Cubre el tema ${token} de principio a fin.`, `${fill}\n`);
  const weak = (id: string, token: string): SkillCatalogEntry =>
    entry(id, id + "-alias", `Mención suelta de ${token} sin más contexto.`, "# Otro\n");
  const catalog = [
    strong("alpha", "alpha", "# alpha"),
    strong("beta", "beta", "# beta"),
    strong("gamma", "gamma", "# gamma"),
    weak("delta", "delta"),
    weak("epsilon", "epsilon")
  ];
  const selection = selectSkillsForRoleAndTask(catalog, "tester", "alpha beta gamma delta epsilon");
  assert.equal(selection.mode, "selected");
  assert.ok(selection.selected.length <= 3);
  assert.deepEqual(selection.selected.map((skill) => skill.id), ["alpha", "beta", "gamma"]);
});

test("falls back safely when no skill matches", () => {
  const selection = selectSkillsForRoleAndTask(basicCatalog(), "tester", "Prepara un pastel de chocolate con nata.");
  assert.equal(selection.mode, "full");
  assert.equal(selection.fallback, true);
  assert.deepEqual(selection.selected, []);
  assert.ok(selection.reason.includes("sin_coincidencias"));
  // En fallback no se adjunta contenido: el runtime conserva el original.
  assert.ok(selection.references.every((reference) => !("content" in reference)));
});

test("falls back safely on insufficient evidence", () => {
  const catalog = [
    entry("weak-skill", "weak-skill", "Trata la palabra zeta de forma aislada y sin más contexto.", "# Zeta\n")
  ];
  const selection = selectSkillsForRoleAndTask(catalog, "tester", "Explica zeta.");
  assert.equal(selection.mode, "full");
  assert.ok(selection.reason.includes("puntuacion_insuficiente"));
});

test("falls back safely when the cut of three is ambiguous", () => {
  const tie = (id: string, token: string): SkillCatalogEntry =>
    entry(id, id, `Tema ${token} documentado para la prueba de empate.`, `# ${token}\n`);
  const catalog = [tie("alpha", "alpha"), tie("beta", "beta"), tie("gamma", "gamma"), tie("gamma-two", "gamma")];
  const selection = selectSkillsForRoleAndTask(catalog, "tester", "alpha beta gamma");
  assert.equal(selection.mode, "full");
  assert.ok(selection.reason.includes("empate_en_corte"));
});

// ---------------------------------------------------------------------------
// Parser de encabezados y utilidades
// ---------------------------------------------------------------------------

test("parses # and ## headers without losing or merging sections", () => {
  const content = [
    "---", "name: x", "description: d", "---",
    "# Primera sección",
    "texto",
    "## Subsección",
    "más texto",
    "```bash",
    "# comentario dentro de bloque de código",
    "```",
    "# Última sección"
  ].join("\n");
  assert.deepEqual(extractHeaders(content), ["Primera sección", "Subsección", "Última sección"]);
});

test("countLines ignores trailing newlines", () => {
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines("a\nb"), 2);
  assert.equal(countLines(""), 0);
});

// ---------------------------------------------------------------------------
// Loader portable
// ---------------------------------------------------------------------------

test("loadSkillCatalog reads a temporary factory root and tolerates errors", async () => {
  const factoryRoot = mkdtempSync(join(tmpdir(), "factory-selective-root-"));
  mkdirSync(join(factoryRoot, ".opencode", "skills", "loader-skill"), { recursive: true });
  const file = join(factoryRoot, ".opencode", "skills", "loader-skill", "SKILL.md");
  writeFileSync(file, LONG_CONTENT, "utf8");
  const catalog = await loadSkillCatalog(factoryRoot);
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0]!.id, "loader-skill");
  assert.equal(catalog[0]!.path, ".opencode/skills/loader-skill/SKILL.md");
  assert.equal(catalog[0]!.content, LONG_CONTENT);
  assert.equal(catalog[0]!.sha256, createHash("sha256").update(LONG_CONTENT, "utf8").digest("hex"));
  assert.equal(catalog[0]!.lineCount, LONG_CONTENT.replace(/\n+$/, "").split("\n").length);
  // Raíz inexistente: catálogo vacío sin lanzar error.
  assert.deepEqual(await loadSkillCatalog(join(factoryRoot, "no-such-root")), []);
});

test("buildSelectiveSkillContext returns empty string on fallback and a body on safe selection", async () => {
  const factoryRoot = mkdtempSync(join(tmpdir(), "factory-selective-build-"));
  mkdirSync(join(factoryRoot, ".opencode", "skills", "test-and-repair"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "test-and-repair", "SKILL.md"), LONG_CONTENT, "utf8");
  const task = "Corrige el build roto y ejecuta los tests del proyecto.";
  const context = await buildSelectiveSkillContext(factoryRoot, "tester", task);
  assert.ok(context.length > 0);
  assert.ok(context.includes("test-and-repair"));
  assert.ok(context.includes(LONG_CONTENT.trimEnd().split("\n")[6]!));
  // Sin coincidencias: cadena vacía (el runtime conserva el contexto original).
  const empty = await buildSelectiveSkillContext(factoryRoot, "tester", "Prepara un pastel de chocolate.");
  assert.equal(empty, "");
  const report = await buildSelectiveSkillContextReport(factoryRoot, "tester", "Prepara un pastel de chocolate.");
  assert.equal(report.context, "");
  assert.equal(report.selection.fallback, true);
  // La tarea cruda nunca viaja en el bloque, solo su hash.
  assert.ok(!report.selection.taskSha256.includes("pastel"));
});

// ---------------------------------------------------------------------------
// Activación del harness e integración con makeAgentPrompt
// ---------------------------------------------------------------------------

test("resolveAdaptiveHarness activates selectiveContext only when the harness is enabled", () => {
  const neutralEnv: Record<string, string | undefined> = {};
  assert.equal(resolveAdaptiveHarness(undefined, neutralEnv).selectiveContext, false);
  assert.equal(resolveAdaptiveHarness(false, neutralEnv).selectiveContext, false);
  assert.equal(resolveAdaptiveHarness(true, neutralEnv).selectiveContext, true);
  assert.equal(resolveAdaptiveHarness(undefined, { FACTORY_ADAPTIVE_HARNESS: "1" }).selectiveContext, true);
});

function agentFixture(agentId: string): Parameters<typeof makeAgentPrompt>[0] {
  return {
    id: "agent-run-" + agentId, runId: "run-test", agentId,
    engine: "opencode", modelId: "opencode-go/glm-5.3-flash",
    permissionProfile: "read-only", permissionMode: "automatic",
    permissionReason: "prueba", enabled: true
  };
}

const ROLE_INSTRUCTIONS = "Actúa como tester: verifica con evidencia real, sin inventar resultados.";
const INSTRUCTIONS = "Ejecuta la batería de tests y corrige el build roto.";
const PROJECT_CONTEXT = "CONTEXTO: proyecto de prueba.";
const PROFILE: AdaptiveHarnessProfile = {
  enabled: true, promptDedup: false, selectiveHandoffs: false, adaptiveRoster: true
};

function promptWithSelectiveContext(selectiveSkillContext?: string): string {
  const previousResults: AgentResult[] = [];
  const agent = agentFixture("tester");
  return selectiveSkillContext === undefined
    ? makeAgentPrompt(agent, INSTRUCTIONS, ROLE_INSTRUCTIONS, PROJECT_CONTEXT,
        previousResults, "HANDOFF-TESTER-1", false, "", PROFILE)
    : makeAgentPrompt(agent, INSTRUCTIONS, ROLE_INSTRUCTIONS, PROJECT_CONTEXT,
        previousResults, "HANDOFF-TESTER-1", false, "", PROFILE, selectiveSkillContext);
}

test("makeAgentPrompt adds the selective skills section additively and preserves role instructions", () => {
  const baseline = promptWithSelectiveContext();
  // Sin contexto seleccionado: prompt idéntico byte a byte al baseline.
  assert.equal(promptWithSelectiveContext(""), baseline);
  const withContext = promptWithSelectiveContext(
    "Modo: selected · Rol: tester · SKILL de prueba con SHA-256: abc.");
  assert.notEqual(withContext, baseline);
  assert.ok(withContext.includes("CONTEXTO SELECTIVO DE SKILLS (EVIDENCIA ÍNTEGRA CON PROCEDENCIA):"));
  // Secciones previas íntegras: rol, instrucciones y handoffs intactos.
  assert.ok(withContext.includes("INSTRUCCIONES DE TU ROL:"));
  assert.ok(withContext.includes(ROLE_INSTRUCTIONS));
  assert.ok(withContext.includes("OBJETIVO E INSTRUCCIONES DEL USUARIO:"));
  assert.ok(withContext.includes(INSTRUCTIONS));
  assert.ok(withContext.includes("PROTOCOLO DE ENTREGA:"));
  const handoffsLine = "No hay handoffs previos. Trabaja independientemente dentro de esta ola.";
  assert.ok(withContext.includes(handoffsLine));
  // La sección es ADITIVA: el prompt coincide con el baseline hasta su
  // última línea (handoffs), que conserva como cierre tras la sección.
  assert.ok(withContext.startsWith(baseline.slice(0, baseline.length - handoffsLine.length)));
  assert.ok(withContext.endsWith(handoffsLine));
});

// ---------------------------------------------------------------------------
// Fase A · Catálogo multi-raíz
// ---------------------------------------------------------------------------

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const OPENCODE_SKILL_IDS = [
  "continuous-workflow", "dependency-audit", "implementation-plan",
  "independent-review", "java-build-quality", "metric-collector",
  "project-discovery", "security-audit", "security-scan",
  "spring-boot-architecture", "systematic-debugging", "test-and-repair"
];

test("loadSkillCatalog indexes the real multi-root catalog of the repository", async () => {
  const catalog = await loadSkillCatalog(REPO_ROOT);
  assert.equal(catalog.length, 16);
  const ids = catalog.map((entry) => entry.id);
  // Orden ascendente por id en todo el catálogo.
  assert.deepEqual(ids, [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  // Las 12 skills de .opencode/skills.
  for (const id of OPENCODE_SKILL_IDS) assert.ok(ids.includes(id), "falta " + id);
  // La skill de .agents/skills.
  assert.ok(ids.includes("reverse-engineer-anything"));
  const reverse = catalog.find((entry) => entry.id === "reverse-engineer-anything")!;
  assert.equal(reverse.path, ".agents/skills/reverse-engineer-anything/SKILL.md");
  // Las 3 skills del plugin nativo.
  for (const id of ["plan", "status", "workflow"]) {
    assert.ok(ids.includes(id), "falta " + id);
    const skill = catalog.find((entry) => entry.id === id)!;
    assert.equal(skill.path, "native/plugin/skills/" + id + "/SKILL.md");
  }
  for (const entry of catalog) {
    assert.ok(entry.sha256.length === 64);
    assert.ok(!entry.path.includes("\\"));
  }
});

test("loadSkillCatalog honors root precedence, dedupes by id and ignores invalid ids", async () => {
  const factoryRoot = mkdtempSync(join(tmpdir(), "factory-selective-roots-"));
  const opencodeAlpha = "# alpha fuente .opencode\n";
  const sharedFromOpencode = "# shared de .opencode\n";
  const sharedFromAgents = "# shared de .agents\n";
  mkdirSync(join(factoryRoot, ".opencode", "skills", "alpha"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "alpha", "SKILL.md"), opencodeAlpha, "utf8");
  mkdirSync(join(factoryRoot, ".opencode", "skills", "shared"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "shared", "SKILL.md"), sharedFromOpencode, "utf8");
  // Ids inválidos en la primera raíz: mayúsculas, espacios y guion inicial.
  mkdirSync(join(factoryRoot, ".opencode", "skills", "UpperCase"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "UpperCase", "SKILL.md"), "# invalida\n", "utf8");
  mkdirSync(join(factoryRoot, ".opencode", "skills", "con espacio"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "con espacio", "SKILL.md"), "# invalida\n", "utf8");
  mkdirSync(join(factoryRoot, ".opencode", "skills", "-bad"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "-bad", "SKILL.md"), "# invalida\n", "utf8");
  mkdirSync(join(factoryRoot, ".agents", "skills", "shared"), { recursive: true });
  writeFileSync(join(factoryRoot, ".agents", "skills", "shared", "SKILL.md"), sharedFromAgents, "utf8");
  mkdirSync(join(factoryRoot, ".agents", "skills", "beta"), { recursive: true });
  writeFileSync(join(factoryRoot, ".agents", "skills", "beta", "SKILL.md"), "# beta de .agents\n", "utf8");
  mkdirSync(join(factoryRoot, "native", "plugin", "skills", "gamma"), { recursive: true });
  writeFileSync(join(factoryRoot, "native", "plugin", "skills", "gamma", "SKILL.md"), "# gamma del plugin\n", "utf8");

  const catalog = await loadSkillCatalog(factoryRoot);
  assert.deepEqual(catalog.map((entry) => entry.id), ["alpha", "beta", "gamma", "shared"]);
  const shared = catalog.find((entry) => entry.id === "shared")!;
  // Dedupe por id: gana la PRIMERA raíz (.opencode/skills) con su contenido y path.
  assert.equal(shared.content, sharedFromOpencode);
  assert.equal(shared.path, ".opencode/skills/shared/SKILL.md");
  assert.ok(catalog.every((entry) => entry.id !== "Upper Case" && entry.id !== "-bad"));
  // Ruta inexistente: sin lanzar, catálogo vacío.
  assert.deepEqual(await loadSkillCatalog(join(factoryRoot, "no-such")), []);
});

test("loadSkillCatalog prefers the reference layout of the built skills root", async () => {
  const factoryRoot = mkdtempSync(join(tmpdir(), "factory-selective-built-"));
  const original = LONG_CONTENT;
  const pointer = [
    "---", "name: plan", "description: Puntero construido de la skill original plan.",
    "---", "", "Lee reference/SKILL.md con lectura autorizada.", ""
  ].join("\n");
  mkdirSync(join(factoryRoot, "skills", "plan", "reference"), { recursive: true });
  writeFileSync(join(factoryRoot, "skills", "plan", "reference", "SKILL.md"), original, "utf8");
  writeFileSync(join(factoryRoot, "skills", "plan", "SKILL.md"), pointer, "utf8");
  mkdirSync(join(factoryRoot, "skills", "status"), { recursive: true });
  writeFileSync(join(factoryRoot, "skills", "status", "SKILL.md"), "# Estado\n", "utf8");
  const catalog = await loadSkillCatalog(factoryRoot);
  assert.deepEqual(catalog.map((entry) => entry.id), ["plan", "status"]);
  const plan = catalog.find((entry) => entry.id === "plan")!;
  // El original preservado en reference/ gana sobre el puntero construido.
  assert.equal(plan.content, original);
  assert.equal(plan.path, "skills/plan/reference/SKILL.md");
  // Sin reference/, el SKILL.md directo del layout construido se indexa.
  const status = catalog.find((entry) => entry.id === "status")!;
  assert.equal(status.content, "# Estado\n");
  assert.equal(status.path, "skills/status/SKILL.md");
});

// ---------------------------------------------------------------------------
// Fase A · Dedupe exacto y control de margen (opciones aditivas)
// ---------------------------------------------------------------------------

function tempFactoryWithRepairSkill(): string {
  const factoryRoot = mkdtempSync(join(tmpdir(), "factory-selective-options-"));
  mkdirSync(join(factoryRoot, ".opencode", "skills", "test-and-repair"), { recursive: true });
  writeFileSync(join(factoryRoot, ".opencode", "skills", "test-and-repair", "SKILL.md"), LONG_CONTENT, "utf8");
  return factoryRoot;
}

const REPAIR_TASK = "Corrige el build roto y ejecuta los tests del proyecto.";

test("buildSelectiveSkillContextReport dedupes skills whose intact content already exists", async () => {
  const factoryRoot = tempFactoryWithRepairSkill();
  const report = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK, {
    existingText: LONG_CONTENT
  });
  // Todo el contenido de la skill ya está íntegro en el texto: fallback sin bloque.
  assert.equal(report.context, "");
  assert.equal(report.selection.mode, "full");
  assert.equal(report.selection.fallback, true);
  assert.ok(report.selection.reason.startsWith("dedupe_completo:"));
  assert.deepEqual(report.deduplicatedSkillIds, ["test-and-repair"]);
  assert.ok(report.selection.selected.length === 0);
  // Referencias del catálogo intactas.
  assert.deepEqual(report.selection.references.map((reference) => reference.id), ["test-and-repair"]);
});

test("buildSelectiveSkillContextReport does NOT dedupe partial fragments and attaches intact content", async () => {
  const factoryRoot = tempFactoryWithRepairSkill();
  const fragment = LONG_CONTENT.slice(0, 60); // solo un fragmento, no el íntegro
  const report = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK, {
    existingText: fragment
  });
  assert.ok(report.context.length > 0);
  assert.ok(!report.deduplicatedSkillIds);
  assert.equal(report.selection.fallback, false);
  // El contenido íntegro se adjunta (la coincidencia parcial no deduplica).
  assert.ok(report.context.includes("Línea de relleno número 54"));
  assert.equal(report.blockChars, report.context.length);
});

test("buildSelectiveSkillContextReport respects the block budget with explicit fallback", async () => {
  const factoryRoot = tempFactoryWithRepairSkill();
  const tight = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK, {
    maxBlockChars: 10
  });
  assert.equal(tight.context, "");
  assert.equal(tight.selection.mode, "full");
  assert.equal(tight.selection.fallback, true);
  assert.ok(tight.selection.reason.startsWith("bloque_excede_margen:"));
  assert.ok(tight.selection.reason.includes("10"));
  assert.deepEqual(tight.omittedByBudget, ["test-and-repair"]);

  const wide = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK, {
    maxBlockChars: 1_000_000
  });
  assert.ok(wide.context.length > 0);
  assert.equal(wide.selection.fallback, false);
  assert.equal(wide.blockChars, wide.context.length);
  assert.ok(wide.blockChars <= 1_000_000);

  const invalid = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK, {
    maxBlockChars: 0
  });
  assert.equal(invalid.context, "");
  assert.ok(invalid.selection.reason.startsWith("margen_invalido:"));
  assert.equal(invalid.selection.fallback, true);
});

test("buildSelectiveSkillContextReport without options keeps the legacy report exactly", async () => {
  const factoryRoot = tempFactoryWithRepairSkill();
  const legacy = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK);
  assert.deepEqual(Object.keys(legacy), ["context", "selection"]);
  const empty = await buildSelectiveSkillContextReport(factoryRoot, "tester", REPAIR_TASK, {});
  assert.equal(JSON.stringify(empty), JSON.stringify(legacy));
  assert.deepEqual(Object.keys(empty), Object.keys(legacy));
  // El contexto heredado se conserva íntegro y sin tarea cruda.
  assert.ok(legacy.context.includes(LONG_CONTENT.trimEnd()));
  assert.ok(!legacy.context.includes(REPAIR_TASK));
  // buildSelectiveSkillContext sin opciones devuelve el mismo bloque.
  const contextLegacy = await buildSelectiveSkillContext(factoryRoot, "tester", REPAIR_TASK);
  assert.equal(contextLegacy, legacy.context);
});
