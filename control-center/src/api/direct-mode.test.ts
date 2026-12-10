import assert from "node:assert/strict";
import { test } from "node:test";
import { directModeAssignments, directModePlan, directResumeSession, validateDirectMode, openCodeMessageIds, onlyNewOpenCodeMessages, verifyDirectOpenCodeSession, openCodeTurnUsage } from "./direct-mode.js";
import { planTask } from "./task-planner.js";
import { extractCanonicalOpenCodeAssistantText } from "./orchestration.js";
import type { AgentAssignment, ExecutionSnapshot, FavoriteModel } from "./database.js";

const mode = { engine: "opencode", modelId: "opencode-go/example" } as const;
const favorites: FavoriteModel[] = [{ ...mode, provider: "opencode", tier: "economy" }];
test("direct mode validates the active favorite and never mutates saved assignments", () => {
  assert.deepEqual(validateDirectMode(mode, favorites, "opencode-go"), mode);
  assert.throws(() => validateDirectMode({ ...mode, modelId: "wrong" }, favorites, "opencode-go"), /favorito/);
  assert.throws(() => validateDirectMode("opencode", favorites, "opencode-go"), /inválido/);
  const assignments: AgentAssignment[] = [{ agentId: "architect", engine: "claude", modelId: "original",
    enabled: true, permissionProfile: "workspace-write", permissionMode: "manual" }];
  assert.deepEqual(directModeAssignments(assignments, mode)[0], { ...assignments[0], ...mode, permissionProfile: "read-only", permissionMode: "automatic" });
  assert.equal(assignments[0]!.engine, "claude");
  assert.equal(assignments[0]!.permissionProfile, "workspace-write");
  assert.throws(() => directModeAssignments([{ ...assignments[0]!, enabled: false }], mode), /Habilita/);
});
test("direct mode converts all conversational requests into read-only consultation", () => {
  for (const request of ["Explícame este servicio", "Implementa un servicio", "Ejecuta npm test", "Realiza una auditoría de seguridad completa del proyecto", "Corrige las vulnerabilidades detectadas"]) {
    const plan = directModePlan(planTask(request));
    assert.deepEqual(plan.recommendedAgents, ["architect"]);
    assert.equal(plan.changesExpected, false);
    assert.notEqual(plan.kind, "testing");
    assert.notEqual(plan.securityOperation.kind, "full_audit");
    assert.notEqual(plan.securityOperation.kind, "remediation");
  }
});
test("native resume requires a matching completed direct round, project, provider, scope and actor", () => {
  const previous = { run: { status: "succeeded", projectPath: "/project", configurationSnapshot: { directMode: mode, claudeProvider: "opencode-go", auditorScope: "" } },
    agents: [{ agentId: "architect", ...mode, status: "succeeded", permissionProfile: "read-only", sessionId: "native-1" },
      { agentId: "tester", status: "skipped" }] } as unknown as ExecutionSnapshot;
  assert.equal(directResumeSession(previous, mode, "/project", "opencode-go", ""), "native-1");
  assert.equal(directResumeSession(previous, mode, "/different", "opencode-go", ""), undefined);
  assert.equal(directResumeSession(previous, mode, "/project", "anthropic", ""), undefined);
  assert.equal(directResumeSession(previous, mode, "/project", "opencode-go", "other"), undefined);
  assert.equal(directResumeSession({ ...previous, run: { ...previous.run, status: "failed" } }, mode, "/project", "opencode-go", ""), undefined);
  assert.equal(directResumeSession({ ...previous, run: { ...previous.run, configurationSnapshot: null } }, mode, "/project", "opencode-go", ""), undefined);
});
test("native history isolates the new turn and cannot return old final text", () => {
  const old = { info: { id: "old", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "old answer" }] };
  const current = { id: "new", type: "assistant", finish: "stop", content: [{ type: "text", text: "new answer" }] };
  const ids = openCodeMessageIds({ data: [old] });
  assert.equal(extractCanonicalOpenCodeAssistantText(onlyNewOpenCodeMessages({ data: [old] }, ids)), null);
  assert.equal(extractCanonicalOpenCodeAssistantText(onlyNewOpenCodeMessages([old, current], ids)), "new answer");
  assert.throws(() => openCodeMessageIds({ data: [old, old] }), /identidad/i);
  assert.throws(() => openCodeMessageIds(null), /no verificable/);
});
test("resume verifies native model, location and exact permission rules", () => {
  const permissions = [{ action: "*", resource: "*", effect: "deny" }];
  const session = { id: "ses-1", agent: "architect", model: { providerID: "opencode-go", id: "example" }, location: { directory: "/project" }, permissions };
  assert.equal(verifyDirectOpenCodeSession({ data: session }, "ses-1", "/project", mode, permissions).id, "ses-1");
  assert.throws(() => verifyDirectOpenCodeSession({ data: session }, "ses-1", "/other", mode, permissions));
  assert.throws(() => verifyDirectOpenCodeSession({ data: { ...session, permissions: [] } }, "ses-1", "/project", mode, permissions));
});

test("native token accounting subtracts only the current session baseline", () => {
  const before = { id: "s", tokens: { input: 100, output: 20, cache: { read: 10, write: 0 } } };
  const after = { id: "s", tokens: { input: 150, output: 28, cache: { read: 30, write: 2 } } };
  assert.deepEqual(openCodeTurnUsage(before, after), { source: "opencode-session-delta", input: 50, output: 8, reasoning: null, cacheRead: 20, cacheWrite: 2, partial: false });
  assert.equal(openCodeTurnUsage(before, { ...after, id: "different" }), null);
  assert.equal(openCodeTurnUsage(after, before), null);
});

test("the Salesforce evidence request with explicit read-only scope is admitted despite descriptive implementation terms", () => {
  const request = "Necesito realizar una investigación técnica exhaustiva de la integración con Salesforce. Identifica todas las operaciones SOAP o REST de Salesforce implementadas en el proyecto. Para cada consumo entrega request completo, response real disponible y cURL. Revisa los perfiles develop y producción. No inventes respuestas.\n- Trabaja exclusivamente en modo de solo lectura.\n- No modifiques archivos ni configuraciones.\n- No realices commit, push o despliegues.\n- No efectúes nuevos intentos de autenticación contra Salesforce sin autorización expresa.";
  const oldPlan = planTask(request);
  assert.equal(oldPlan.changesExpected, true);
  const plan = directModePlan(oldPlan);
  assert.equal(plan.changesExpected, false);
  assert.equal(plan.kind, "diagnosis");
  assert.deepEqual(plan.recommendedAgents, ["architect"]);
});
test("Salesforce follow-up does not require repeating an exact read-only incantation", () => {
  const request = "No necesito nuevamente nombres de variables. Busca los valores reales del request y response. Si los logs actuales no contienen el request completamente resuelto, prepara una propuesta de diagnóstico temporal para instrumentar WebClient. La propuesta debe evitar cambios permanentes. No apliques modificaciones, no realices nuevos intentos de autenticación ni ejecutes consumos contra producción sin mi autorización expresa. Entrega la evidencia técnica para el correo.";
  const original = planTask(request);
  assert.equal(original.changesExpected, true);
  const plan = directModePlan(original);
  assert.equal(plan.changesExpected, false);
  assert.deepEqual(plan.recommendedAgents, ["architect"]);
  assert.equal(plan.kind, "diagnosis");
});
