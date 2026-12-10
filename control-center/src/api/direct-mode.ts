import type { AgentAssignment, ClaudeProviderId, FavoriteModel, EngineId, ExecutionSnapshot } from "./database.js";
import type { TaskPlan } from "./task-planner.js";

export interface DirectMode { engine: EngineId; modelId: string }
export function validateDirectMode(value: unknown, favorites: readonly FavoriteModel[], provider: ClaudeProviderId): DirectMode | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Modo directo inválido.");
  const { engine, modelId } = value as Record<string, unknown>;
  if ((engine !== "opencode" && engine !== "claude") || typeof modelId !== "string" ||
      !favorites.some(f => f.engine === engine && f.modelId === modelId && f.provider === (engine === "claude" ? provider : "opencode")))
    throw new Error("El modo directo requiere un motor y modelo favorito válido del proveedor activo.");
  return { engine, modelId };
}

/** An explicit read-only scope resolves descriptive words misclassified as
 * actions. It does not authorize changes: the direct roster and runner
 * still enforce read-only independently of the natural-language classifier. */
export function directModePlan(plan: TaskPlan, instructions = ""): TaskPlan {
  const scope = instructions.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const explicitlyReadOnly = /(?:^|[.!;\n])\s*(?:[-*]\s*)?(?:trabaja|trabajar|opera|operar|realiza el analisis|analiza|investiga)\s+(?:(?:exclusivamente|unicamente|solamente)\s+)?(?:en\s+)?(?:modo\s+de\s+|modo\s+)?solo lectura\b/.test(scope)
    || /(?:^|\n)\s*(?:[-*]\s*)?(?:modo|permisos|alcance)\s*:\s*solo lectura\s*[.!]?\s*(?:\n|$)/.test(scope);
  if ((!explicitlyReadOnly && (plan.changesExpected || plan.kind === "testing")) || plan.securityOperation.kind === "full_audit" || plan.securityOperation.kind === "remediation")
    throw new Error("El modo directo es de consulta y solo lectura. Selecciona Modo fábrica para cambios, ejecución de pruebas o auditorías completas.");
  return { ...plan, kind: explicitlyReadOnly && (plan.changesExpected || plan.kind === "testing") ? "diagnosis" : plan.kind, depth: "focused", complexity: "low", recommendedAgents: ["architect"],
    changesExpected: false, reasons: ["Consulta directa con un único motor y permisos de solo lectura."] };
}

export function directModeAssignments(assignments: AgentAssignment[], mode: DirectMode): AgentAssignment[] {
  const architect = assignments.find(a => a.agentId === "architect");
  if (!architect?.enabled) throw new Error("Habilita el Arquitecto antes de usar el modo directo.");
  return assignments.map(a => a.agentId === "architect" ? { ...a, ...mode, permissionMode: "automatic", permissionProfile: "read-only" } : a);
}

/** Resume only the immediately preceding completed direct read-only turn.
 * No session identifier is accepted from the browser or from agent output. */
export function directResumeSession(previous: ExecutionSnapshot | undefined, mode: DirectMode, project: string,
  provider: ClaudeProviderId, auditorScope: string): string | undefined {
  if (!previous || previous.run.status !== "succeeded" || previous.run.projectPath !== project) return undefined;
  const snapshot = previous.run.configurationSnapshot;
  if (!snapshot?.directMode || snapshot.directMode.engine !== mode.engine ||
      snapshot.directMode.modelId !== mode.modelId || snapshot.claudeProvider !== provider ||
      (snapshot.auditorScope ?? "") !== auditorScope) return undefined;
  const agents = previous.agents.filter(a => a.status !== "skipped");
  const agent = agents.length === 1 ? agents[0] : undefined;
  return agent?.status === "succeeded" && agent.agentId === "architect" && agent.engine === mode.engine &&
    agent.modelId === mode.modelId && agent.permissionProfile === "read-only" && agent.sessionId
    ? agent.sessionId : undefined;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function openCodeMessageIds(payload: unknown): Set<string> {
  const items = Array.isArray(payload) ? payload : object(payload).data;
  if (!Array.isArray(items)) throw new Error("Historial OpenCode no verificable.");
  const ids = new Set<string>();
  for (const item of items) {
    const message = object(item), id = object(message.info).id ?? message.id;
    if (typeof id !== "string" || !id || ids.has(id)) throw new Error("Identidad de mensaje OpenCode no verificable.");
    ids.add(id);
  }
  return ids;
}
export function onlyNewOpenCodeMessages(payload: unknown, previous: ReadonlySet<string>): unknown[] {
  const items = Array.isArray(payload) ? payload : object(payload).data;
  if (!Array.isArray(items)) return [];
  return items.filter(item => {
    const message = object(item), id = object(message.info).id ?? message.id;
    return typeof id === "string" && !previous.has(id);
  });
}

/** Validate native identity, exact read-only rules, and location before reuse. */
export function verifyDirectOpenCodeSession(payload: unknown, sessionId: string, project: string, mode: DirectMode, permissions: unknown): Record<string, unknown> {
  const session = object(object(payload).data ?? payload), model = object(session.model), location = object(session.location);
  if (session.id !== sessionId || session.agent !== "architect" ||
      model.providerID + "/" + model.id !== mode.modelId || location.directory !== project ||
      JSON.stringify(session.permissions) !== JSON.stringify(permissions)) {
    throw new Error("La sesión nativa anterior no coincide con el proyecto, el modelo o los permisos de solo lectura; inicia una ronda nueva en modo fábrica o cambia de motor.");
  }
  return session;
}

/** Native session counters are cumulative; subtract the captured baseline.
 * Unknown counters remain null and cannot be reported as zero consumption. */
export function openCodeTurnUsage(before: unknown, after: unknown) {
  const first = object(before), last = object(after);
  if (!first.id || first.id !== last.id) return null;
  const a = object(first.tokens), b = object(last.tokens);
  const delta = (x: unknown, y: unknown): number | null =>
    typeof x === "number" && Number.isSafeInteger(x) && x >= 0 &&
    typeof y === "number" && Number.isSafeInteger(y) && y >= x ? y - x : null;
  const input = delta(a.input, b.input), output = delta(a.output, b.output);
  if (input === null && output === null) return null;
  return { source: "opencode-session-delta", input, output, reasoning: delta(a.reasoning, b.reasoning),
    cacheRead: delta(object(a.cache).read ?? a.cacheRead, object(b.cache).read ?? b.cacheRead),
    cacheWrite: delta(object(a.cache).write ?? a.cacheWrite, object(b.cache).write ?? b.cacheWrite), partial: false };
}
