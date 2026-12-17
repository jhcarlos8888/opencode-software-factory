import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DatabaseSync } from "node:sqlite";

const isolatedStateDir = mkdtempSync(join(tmpdir(), "factory-control-center-db-test-"));
const previousStateDir = process.env.FACTORY_STATE_DIR;
process.env.FACTORY_STATE_DIR = isolatedStateDir;

// Import only after selecting an isolated state directory: this test must never
// read or mutate the user's real factory database.
const database = await import("./database.js");

test("SQLite state storage is private to the current user", () => {
  const privateStateDir = join(isolatedStateDir, "control-center");
  const stateRootMode = statSync(isolatedStateDir).mode & 0o777;
  const directoryMode = statSync(privateStateDir).mode & 0o777;
  const databaseMode = statSync(join(privateStateDir, "control-center.sqlite")).mode & 0o777;
  assert.equal(stateRootMode, 0o700);
  assert.equal(directoryMode, 0o700);
  assert.equal(databaseMode, 0o600);
});

after(() => {
  if (previousStateDir === undefined) delete process.env.FACTORY_STATE_DIR;
  else process.env.FACTORY_STATE_DIR = previousStateDir;
  rmSync(isolatedStateDir, { recursive: true, force: true });
});

test("SQLite retains all 24,000 characters of the first instruction and its chat history", () => {
  const threadId = "full-length-first-instruction-test";
  const objective = "X".repeat(24_000);
  database.createWorkThread({ id: threadId, projectPath: isolatedStateDir, objective });
  const savedMessage = database.addWorkMessage(threadId, null, 1, "user", objective, "initial-instruction");
  assert.equal(savedMessage.content.length, 24_000);
  const snapshot = database.getWorkThreadSnapshot(threadId);
  assert.equal(snapshot?.thread.objective, objective);
  assert.equal(snapshot?.messages[0]?.content, objective);
  assert.equal(snapshot?.messages[0]?.kind, "initial-instruction");

  assert.throws(() => database.createWorkThread({
    id: "oversized-first-instruction-test",
    projectPath: isolatedStateDir,
    objective: objective + "Y"
  }), /24\.000 caracteres/);
  assert.equal(database.getWorkThreadSnapshot("oversized-first-instruction-test"), null);
});

test("TXT attachment persists every byte, SHA-256 and source round and is confined to its work thread", async () => {
  const { validateInstructionFile, MAX_FILES_PER_WORK_THREAD } = await import("./instruction-files.js");
  const threadId = "txt-attachment-thread";
  const otherThread = "txt-other-thread";
  database.createWorkThread({ id: threadId, projectPath: isolatedStateDir, objective: "Instrucciones en TXT." });
  database.createWorkThread({ id: otherThread, projectPath: isolatedStateDir, objective: "Proceso independiente." });
  const content = "TAREA DE INVESTIGACIÓN\n".repeat(4500) + "\nFIN: validar última sección.";
  const input = validateInstructionFile({ name: "instrucciones_largas.txt", content })!;
  assert.ok(input.byteLength > 24_000);
  const file = database.saveWorkInstructionFile(threadId, 1, input);
  assert.equal(file.name, "instrucciones_largas.txt");
  assert.equal(file.content, content);
  assert.equal(file.roundNumber, 1);
  const recovered = database.getWorkInstructionFile(threadId, file.id);
  assert.equal(recovered?.content, content);
  assert.equal(recovered?.byteLength, Buffer.byteLength(content, "utf8"));
  assert.equal(recovered?.sha256, input.sha256);
  assert.equal(database.getWorkInstructionFile(otherThread, file.id), null);
  const visible = database.getWorkThreadSnapshot(threadId)!;
  assert.equal(visible.instructionFiles.length, 1);
  assert.equal(visible.instructionFiles[0]?.id, file.id);
  assert.equal(visible.instructionFiles[0]?.sha256, input.sha256);
  assert.equal("content" in visible.instructionFiles[0]!, false);
  assert.equal(database.getWorkThreadSnapshot(otherThread)?.instructionFiles.length, 0);

  const small = validateInstructionFile({ name: "nota.txt", content: "Seguir revisando." })!;
  for (let i = 1; i < MAX_FILES_PER_WORK_THREAD; i++) {
    database.saveWorkInstructionFile(threadId, i + 1, small);
  }
  assert.equal(database.listWorkInstructionFiles(threadId).length, MAX_FILES_PER_WORK_THREAD);
  assert.throws(() => database.saveWorkInstructionFile(threadId, 9, small), /máximo de 8/);
});

test("SQLite retains every approval event beyond the UI event window and recovers unfinished work", () => {
  const runId = "database-integration-run";
  const threadId = "database-integration-thread";
  const agentRunId = "database-integration-agent";
  const startedAt = new Date().toISOString();

  database.createWorkThread({
    id: threadId,
    projectPath: isolatedStateDir,
    objective: "Comprobar persistencia y recuperación."
  });
  database.createExecutionRecords({
    id: runId,
    threadId,
    roundNumber: 1,
    configurationSnapshot: null,
    continuityContext: "",
    projectPath: isolatedStateDir,
    instructions: "Comprobar persistencia y recuperación.",
    status: "running",
    startedAt
  }, [{
    id: agentRunId,
    agentId: "architect",
    engine: "claude",
    modelId: "test-model",
    permissionProfile: "approval-required",
    status: "running"
  }]);

  const approvalCount = 350;
  for (let index = 0; index < approvalCount; index++) {
    database.addExecutionEvent(
      runId,
      "HUMAN-REVIEW",
      "success",
      `Autorización limitada a la misma operación durante esta ejecución: operación-${index}.`,
      agentRunId
    );
  }
  // Push old approvals outside the latest-300 general event window.
  for (let index = 0; index < 320; index++) {
    database.addExecutionEvent(runId, "TEST", "info", `INFO-EVENT-${index}`, null);
  }
  database.createExecutionDecision({
    id: "database-integration-pending-decision",
    runId,
    agentRunId,
    engine: "claude",
    engineSessionId: "claude-session",
    engineRequestId: "request-1",
    kind: "permission",
    title: "Autorizar herramienta",
    description: "Aprobación pendiente para la prueba.",
    details: { toolName: "Bash" }
  });

  const approvalEvents = database.getExecutionApprovalEvents(runId);
  assert.equal(approvalEvents.length, approvalCount);
  assert.match(approvalEvents[0]!.message, /operación-0/);
  assert.match(approvalEvents.at(-1)!.message, /operación-349/);

  assert.equal(database.claimExecutionDecision("database-integration-pending-decision"), true);
  assert.equal(database.claimExecutionDecision("database-integration-pending-decision"), false);

  const beforeRecovery = database.getExecutionSnapshot(runId);
  assert.ok(beforeRecovery);
  assert.equal(
    beforeRecovery.events.filter((event) => event.message.includes("Autorización limitada a la misma operación")).length,
    approvalCount
  );
  assert.ok(beforeRecovery.events.some((event) => event.message === "INFO-EVENT-319"));
  assert.equal(beforeRecovery.decisionHistory[0]!.status, "responding");
  assert.equal(beforeRecovery.decisions[0]!.status, "responding");

  database.markUnfinishedExecutionsInterrupted();
  const afterRecovery = database.getExecutionSnapshot(runId);
  assert.ok(afterRecovery);
  assert.equal(afterRecovery.run.status, "interrupted");
  assert.ok(afterRecovery.run.finishedAt);
  const recoveredThread = database.getWorkThreadSnapshot(threadId);
  assert.ok(recoveredThread);
  assert.equal(recoveredThread.thread.status, "failed");
  assert.ok(recoveredThread.messages.some((message) =>
    message.kind === "execution-interrupted" && message.runId === runId
  ));
  assert.equal(afterRecovery.agents[0]!.status, "interrupted");
  assert.ok(afterRecovery.agents[0]!.finishedAt);
  assert.equal(afterRecovery.decisionHistory[0]!.status, "orphaned");
  assert.ok(afterRecovery.decisionHistory[0]!.resolvedAt);
  assert.match(afterRecovery.decisionHistory[0]!.response ?? "", /servicio se reinició/);

  // A second SQLite connection verifies that the results are committed on disk.
  const disk = new DatabaseSync(join(isolatedStateDir, "control-center", "control-center.sqlite"));
  try {
    const run = disk.prepare("SELECT status, finished_at AS finishedAt FROM execution_runs WHERE id = ?")
      .get(runId) as { status: string; finishedAt: string | null };
    const thread = disk.prepare("SELECT status FROM work_threads WHERE id = ?")
      .get(threadId) as { status: string };
    const recoveryMessage = disk.prepare(
      "SELECT kind, run_id AS runId FROM work_messages WHERE thread_id = ? AND kind = 'execution-interrupted'"
    ).get(threadId) as { kind: string; runId: string };
    const agent = disk.prepare("SELECT status, finished_at AS finishedAt FROM execution_agents WHERE id = ?")
      .get(agentRunId) as { status: string; finishedAt: string | null };
    const decision = disk.prepare("SELECT status, resolved_at AS resolvedAt, response FROM execution_decisions WHERE id = ?")
      .get("database-integration-pending-decision") as { status: string; resolvedAt: string | null; response: string | null };
    const persistedApprovals = disk.prepare(
      "SELECT COUNT(*) AS count FROM execution_events WHERE run_id = ? AND message LIKE '%Autorización limitada a la misma operación%'"
    ).get(runId) as { count: number };
    assert.equal(run.status, "interrupted");
    assert.ok(run.finishedAt);
    assert.equal(thread.status, "failed");
    assert.equal(recoveryMessage.kind, "execution-interrupted");
    assert.equal(recoveryMessage.runId, runId);
    assert.equal(agent.status, "interrupted");
    assert.ok(agent.finishedAt);
    assert.equal(decision.status, "orphaned");
    assert.ok(decision.resolvedAt);
    assert.match(decision.response ?? "", /servicio se reinició/);
    assert.equal(persistedApprovals.count, approvalCount);
  } finally {
    disk.close();
  }
});


test("shell execution receipts are queried independently of the latest event window", () => {
  const runId = "shell-receipt-ledger-run";
  const threadId = "shell-receipt-ledger-thread";
  const agentRunId = "shell-receipt-ledger-agent";
  database.createWorkThread({
    id: threadId,
    projectPath: isolatedStateDir,
    objective: "Probar recibos de shell persistidos."
  });
  database.createExecutionRecords({
    id: runId,
    threadId,
    roundNumber: 1,
    configurationSnapshot: null,
    continuityContext: "",
    projectPath: isolatedStateDir,
    instructions: "Probar recibos de shell persistidos.",
    status: "running",
    startedAt: new Date().toISOString()
  }, [{
    id: agentRunId,
    agentId: "tester",
    engine: "opencode",
    modelId: "test-model",
    permissionProfile: "approval-required",
    status: "running"
  }]);

  database.addExecutionEvent(runId, "TESTER", "info",
    "TOOL shell · running · {\"command\":\"./run-tests.sh\",\"workdir\":\"/sandbox\"} · resultado-shell={\"exitCode\":null}", agentRunId);
  database.addExecutionEvent(runId, "TESTER", "info",
    "TOOL shell · completed · {\"command\":\"./run-tests.sh\",\"workdir\":\"/sandbox\"} · resultado-shell={\"exitCode\":1,\"output\":\"CONTRACT FAILURES: 3\"}", agentRunId);
  database.addExecutionEvent(runId, "BUILD", "success",
    "HANDOFF-BUILD: No ejecuté shell. La frase TOOL shell · completed describe un ejemplo, no una llamada nativa.", "build-agent");
  database.addExecutionEvent(runId, "ARCHITECT", "success",
    "Informe: resultado-shell=\"exitCode\":1 es una cita del recibo, no otra ejecución.", "architect-agent");
  for (let index = 0; index < 350; index++) {
    database.addExecutionEvent(runId, "TEST", "info", "EVENT-" + index, null);
  }

  const receipts = database.getExecutionShellToolEvents(runId);
  assert.equal(receipts.length, 2);
  assert.ok(receipts.every((item) => item.message.startsWith("TOOL shell · ")));
  assert.match(receipts[0]!.message, /TOOL shell · running/);
  assert.match(receipts[1]!.message, /TOOL shell · completed/);
  assert.match(receipts[1]!.message, /"exitCode":1/);
  assert.match(receipts[1]!.message, /CONTRACT FAILURES: 3/);
});

test("decision claims are atomic, can be released once, and cannot be resolved twice", () => {
  const runId = "decision-claim-run";
  const threadId = "decision-claim-thread";
  const agentRunId = "decision-claim-agent";
  const decisionId = "decision-claim-record";
  database.createWorkThread({ id: threadId, projectPath: isolatedStateDir, objective: "Probar reserva de decisiones." });
  database.createExecutionRecords({
    id: runId, threadId, roundNumber: 1, configurationSnapshot: null, continuityContext: "",
    projectPath: isolatedStateDir, instructions: "Probar reserva de decisiones.",
    status: "running", startedAt: new Date().toISOString()
  }, [{
    id: agentRunId, agentId: "tester", engine: "opencode", modelId: "test-model",
    permissionProfile: "approval-required", status: "running"
  }]);
  database.createExecutionDecision({
    id: decisionId, runId, agentRunId, engine: "opencode", engineSessionId: "session",
    engineRequestId: "request", kind: "permission", title: "Autorizar lectura",
    description: "Decisión de prueba.", details: { action: "read" }
  });

  assert.equal(database.claimExecutionDecision(decisionId), true);
  assert.equal(database.claimExecutionDecision(decisionId), false);
  assert.equal(database.getExecutionSnapshot(runId)?.decisions[0]?.status, "responding");
  assert.equal(database.releaseExecutionDecisionClaim(decisionId), true);
  assert.equal(database.releaseExecutionDecisionClaim(decisionId), false);
  assert.equal(database.claimExecutionDecision(decisionId), true);
  assert.equal(database.resolveExecutionDecision(decisionId, "approved", "Aprobado una vez."), true);
  assert.equal(database.resolveExecutionDecision(decisionId, "rejected", "No."), false);
  assert.equal(database.releaseExecutionDecisionClaim(decisionId), false);
  assert.equal(database.getExecutionSnapshot(runId)?.decisionHistory[0]?.status, "approved");
});

test("project preflight is bound to project path and discovery depth, then is single-use", () => {
  const projectPath = join(isolatedStateDir, "ROUND4-SANDBOX");
  const depth = "focused";
  const analysis = {
    name: "ROUND4-SANDBOX",
    recommendationReady: true,
    projectPlan: { depth, recommendedAgents: ["architect", "build"] }
  };

  database.recordProjectPreflight(projectPath, depth, analysis);
  assert.equal(database.getProjectPreflight(projectPath, depth)?.decision, null);
  assert.equal(database.getProjectPreflight(projectPath, depth)?.teamSaved, false);
  assert.equal(database.getProjectPreflight(projectPath, "quick"), null);
  assert.equal(database.getProjectPreflight(projectPath, "deep"), null);
  assert.equal(database.decideProjectPreflight(projectPath, "quick", "manual"), false);
  assert.match(database.consumeProjectPreflight(projectPath, "quick").reason ?? "", /profundidad/);

  assert.equal(database.decideProjectPreflight(projectPath, depth, "manual"), true);
  const afterDecision = database.getProjectPreflight(projectPath, depth);
  assert.equal(afterDecision?.decision, "manual");
  assert.equal(afterDecision?.teamSaved, false);
  assert.match(database.consumeProjectPreflight(projectPath, depth).reason ?? "", /Guarda el equipo/);

  const assignments = [
    { agentId: "architect", engine: "claude" as const, modelId: "favorite-claude", permissionMode: "automatic" as const, permissionProfile: "read-only" as const, enabled: true },
    { agentId: "implementer", engine: "opencode" as const, modelId: "favorite-opencode", permissionMode: "manual" as const, permissionProfile: "approval-required" as const, enabled: true }
  ];
  database.saveAssignments(assignments);
  assert.deepEqual(database.listAssignments(), assignments);
  assert.equal(database.getProjectPreflight(projectPath, depth)?.teamSaved, true);

  assert.deepEqual(database.consumeProjectPreflight(projectPath, depth), { consumed: true });
  const consumed = database.getProjectPreflight(projectPath, depth);
  assert.equal(consumed?.consumed, true);
  assert.match(database.consumeProjectPreflight(projectPath, depth).reason ?? "", /ya fue utilizada/);

  // A fresh project-only preconsultation invalidates both the decision and its one-time token.
  database.recordProjectPreflight(projectPath, depth, { ...analysis, name: "ROUND4-SANDBOX-REFRESHED" });
  const refreshed = database.getProjectPreflight(projectPath, depth);
  assert.equal(refreshed?.decision, null);
  assert.equal(refreshed?.teamSaved, false);
  assert.equal(refreshed?.consumed, false);
});

test("metrics-only historical response is recovered atomically from retained reports, once", async () => {
  const { buildExecutionSummary, prepareHandoffOutput, createHandoffId } = await import("./orchestration.js");
  const id = "historical-summary-recovery-run";
  const threadId = "historical-summary-recovery-thread";
  const agentId = "historical-summary-recovery-agent";
  database.createWorkThread({ id: threadId, projectPath: isolatedStateDir, objective: "Diagnóstico" });
  database.createExecutionRecords({ id, projectPath: isolatedStateDir, instructions: "Diagnóstico",
    status: "running", startedAt: new Date().toISOString(), threadId, roundNumber: 2,
    configurationSnapshot: null, continuityContext: "" }, [{ id: agentId, agentId: "reviewer",
    engine: "claude", modelId: "test", permissionProfile: "read-only", status: "running" }]);
  const handoffId = createHandoffId("reviewer", id);
  database.updateExecutionAgent(agentId, { status: "succeeded", handoffOutput: prepareHandoffOutput(
    handoffId + "\n## RESUMEN EJECUTIVO\nEl cambio no fue aplicado.\n## HALLAZGOS CLAVE\n- El servicio devuelve null.\n## PRÓXIMOS PASOS\n- Implementar el ajuste.", handoffId) });
  const prior = buildExecutionSummary({ instructions: "Diagnóstico", agents: database.getExecutionSnapshot(id)!.agents, results: [] });
  prior.overview = "Se completaron 1 de 7 agentes registrados. Se entregaron 0 handoffs.";
  database.updateExecutionSummary(id, prior);
  database.addWorkMessage(threadId, id, 2, "assistant", "Ronda 2\n" + prior.overview, "round-summary");
  database.updateExecutionRun(id, "succeeded", true);
  assert.equal(database.recoverMetricsOnlySummaries(), 1);
  const snapshot = database.getWorkThreadSnapshot(threadId)!;
  assert.match(snapshot.rounds[0]!.run.summary!.overview, /El cambio no fue aplicado/);
  assert.match(snapshot.messages[0]!.content, /Implementar el ajuste/);
  assert.equal(snapshot.rounds[0]!.run.summary!.verdict, prior.verdict);
  assert.deepEqual(snapshot.rounds[0]!.run.summary!.approvals, prior.approvals);
  assert.equal(database.recoverMetricsOnlySummaries(), 0);
});

// RC8: integridad de handoffs persistidos y vistas explícitas de eventos.

test("RC8: handoff output persists the full record with chunks and metadata without content or chunks", async () => {
  const { prepareHandoffOutput, createHandoffId } = await import("./orchestration.js");
  const runId = "handoff-chunks-run";
  const threadId = "handoff-chunks-thread";
  const agentRunId = "handoff-chunks-agent";
  database.createWorkThread({ id: threadId, projectPath: isolatedStateDir, objective: "Probar troceado de handoff." });
  database.createExecutionRecords({
    id: runId, threadId, roundNumber: 1, configurationSnapshot: null, continuityContext: "",
    projectPath: isolatedStateDir, instructions: "Probar troceado de handoff.",
    status: "running", startedAt: new Date().toISOString()
  }, [{
    id: agentRunId, agentId: "tester", engine: "opencode", modelId: "test-model",
    permissionProfile: "read-only", status: "running"
  }]);
  const handoffId = createHandoffId("tester", runId);
  const critical = "DATO_CRITICO_FINAL_9f3a_db";
  const output = prepareHandoffOutput(handoffId + "\n" + "detalle. ".repeat(8000) + "\n" + critical, handoffId);
  assert.equal(output.truncated, true);
  database.updateExecutionAgent(agentRunId, { status: "succeeded", handoffOutput: output });

  // El registro completo (con chunks) se recupera desde handoff_output_json.
  const recovered = database.getExecutionAgentHandoffOutput(runId, agentRunId);
  assert.ok(recovered);
  assert.equal(recovered!.content, output.content);
  assert.equal(recovered!.truncated, true);
  assert.deepEqual(recovered!.contentChunks, output.contentChunks);
  assert.equal(recovered!.sourceSha256, output.sourceSha256);
  assert.equal(recovered!.contentChunks?.join("").endsWith(critical), true);

  // Los metadatos NUNCA llevan content ni contentChunks.
  const disk = new DatabaseSync(join(isolatedStateDir, "control-center", "control-center.sqlite"));
  try {
    const row = disk.prepare(
      "SELECT handoff_output_json AS full, handoff_output_meta_json AS meta FROM execution_agents WHERE id = ?"
    ).get(agentRunId) as { full: string; meta: string };
    const metadata = JSON.parse(row.meta) as Record<string, unknown>;
    assert.equal("content" in metadata, false);
    assert.equal("contentChunks" in metadata, false);
    assert.equal(metadata.sourceSha256, output.sourceSha256);
    assert.equal(metadata.sourceStoredFully, true);
    const full = JSON.parse(row.full) as Record<string, unknown>;
    assert.equal(full.content, output.content);
    assert.deepEqual(full.contentChunks, output.contentChunks);
  } finally {
    disk.close();
  }
});

test("RC8: oversized execution events persist an explicit bounded view that keeps the critical tail", () => {
  const runId = "event-bounds-run";
  const threadId = "event-bounds-thread";
  const agentRunId = "event-bounds-agent";
  database.createWorkThread({ id: threadId, projectPath: isolatedStateDir, objective: "Probar límite de eventos." });
  database.createExecutionRecords({
    id: runId, threadId, roundNumber: 1, configurationSnapshot: null, continuityContext: "",
    projectPath: isolatedStateDir, instructions: "Probar límite de eventos.",
    status: "running", startedAt: new Date().toISOString()
  }, [{
    id: agentRunId, agentId: "architect", engine: "claude", modelId: "test-model",
    permissionProfile: "read-only", status: "running"
  }]);
  const critical = "DATO_CRITICO_FINAL_9f3a_event";
  const longMessage = "INICIO_DEL_INFORME ".repeat(900) + critical;
  assert.ok(longMessage.length > 12000);
  database.addExecutionEvent(runId, "DELEGATE", "handoff-observed", longMessage, agentRunId);
  const snapshot = database.getExecutionSnapshot(runId)!;
  const stored = snapshot.events.find((event) => event.kind === "handoff-observed");
  assert.ok(stored);
  assert.ok(stored!.message.length <= 12000);
  assert.match(stored!.message, /EVENTO RECORTADO POR EL LEDGER/);
  assert.match(stored!.message, /longitud original \d+ caracteres/);
  assert.match(stored!.message, /get_handoff/);
  assert.ok(stored!.message.endsWith(critical));
  // Usage is structured accounting: even long JSON remains valid, exact and
  // available to the ledger; the display limit must not erase consumption.
  const usage = JSON.stringify({engine:"opencode",usage:{input:1234,output:567},usageKnown:true,
    toolTelemetry:{fingerprints:Array.from({length:700},(_,i)=>String(i).padStart(32,"0"))}});
  assert.ok(usage.length>12000);
  database.addExecutionEvent(runId,"DELEGATE","usage-tokens",usage,agentRunId);
  const usageEvent=database.getExecutionSnapshot(runId)!.events.find(e=>e.kind==="usage-tokens");
  assert.equal(usageEvent?.message,usage);
  assert.deepEqual(JSON.parse(usageEvent!.message).usage,{input:1234,output:567});
  // Un mensaje dentro del límite queda intacto.
  database.addExecutionEvent(runId, "TEST", "info", "MENSAJE_CORTO_INTACTO", agentRunId);
  const shortSnapshot = database.getExecutionSnapshot(runId)!;
  assert.ok(shortSnapshot.events.some((event) => event.message === "MENSAJE_CORTO_INTACTO"));
});
