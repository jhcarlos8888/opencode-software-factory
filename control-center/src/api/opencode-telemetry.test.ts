import assert from "node:assert/strict";
import { test } from "node:test";
import { extractOpenCodeTokenUsage, countOpenCodeToolCalls } from "./orchestration.js";

// Fixture con la forma REAL del ejecutor OpenCode v2 instalado (sesión de la
// aceptación completa RC8): mensajes assistant con info.tokens y totales de
// sesión coincidentes (3908/295/709, caché read 6888).
const realMessages = {
  data: [
    { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "analiza" }] },
    { info: { id: "m2", role: "assistant", finish: "tool-calls", model: { providerID: "opencode", id: "muse-ember-1.1-free" }, cost: 0, tokens: { input: 3375, output: 81, reasoning: 138, cache: { read: 0, write: 0 } } }, parts: [{ type: "tool", tool: "read" }] },
    { info: { id: "m3", role: "assistant", finish: "tool-calls", cost: 0, tokens: { input: 324, output: 72, reasoning: 2, cache: { read: 3316, write: 0 } } }, parts: [] },
    { info: { id: "m4", role: "assistant", finish: "stop", cost: 0, tokens: { input: 209, output: 142, reasoning: 569, cache: { read: 3572, write: 0 } } }, parts: [{ type: "text", text: "informe" }] }
  ]
};

test("telemetría P0: suma tokens de mensajes assistant terminales sin duplicar", () => {
  const usage = extractOpenCodeTokenUsage(realMessages);
  assert.deepEqual(usage, {
    inputTokens: 3908, outputTokens: 295, reasoningTokens: 709,
    cacheReadTokens: 6888, cacheWriteTokens: 0, costUsd: 0, source: "messages", messagesCounted: 3
  });
});

test("telemetría P0: el mismo mensaje repetido no duplica el consumo", () => {
  const duplicated = { data: [...realMessages.data, realMessages.data[3]] };
  const usage = extractOpenCodeTokenUsage(duplicated);
  assert.equal(usage?.inputTokens, 3908);
  assert.equal(usage?.messagesCounted, 3);
});

test("telemetría P0: fallback al total acumulado de la sesión", () => {
  const session = { data: { id: "ses_x", tokens: { input: 3908, output: 295, reasoning: 709, cache: { read: 6888, write: 0 } }, cost: 0 } };
  const usage = extractOpenCodeTokenUsage({ data: [] }, session);
  assert.equal(usage?.source, "session");
  assert.equal(usage?.inputTokens, 3908);
  assert.equal(usage?.cacheReadTokens, 6888);
});

test("telemetría P0: sin evidencia válida devuelve null (jamás estima)", () => {
  assert.equal(extractOpenCodeTokenUsage({ data: [{ info: { id: "a", role: "assistant", finish: "stop" }, parts: [] }] }), null);
  assert.equal(extractOpenCodeTokenUsage(null, { data: { usage: { input: 10, output: 5 } } }), null);
  assert.equal(extractOpenCodeTokenUsage({ data: [{ info: { id: "b", role: "assistant", tokens: { input: -1, output: 5 } }, parts: [] }] }), null);
  assert.equal(extractOpenCodeTokenUsage({ data: [{ info: { id: "c", role: "assistant", tokens: { input: 1.5, output: 5 } }, parts: [] }] }), null);
  assert.equal(extractOpenCodeTokenUsage(undefined), null);
});

test("telemetría P0: acepta la forma plana data.tokens de session_message", () => {
  const usage = extractOpenCodeTokenUsage([
    { id: "x1", type: "assistant", data: { tokens: { input: 100, output: 20, reasoning: 3, cache: { read: 7, write: 1 } }, cost: 0.5, finish: "stop" } }
  ]);
  assert.equal(usage?.inputTokens, 100);
  assert.equal(usage?.cacheReadTokens, 7);
  assert.equal(usage?.cacheWriteTokens, 1);
  assert.equal(usage?.costUsd, 0.5);
});

test("telemetría P2: mensaje assistant sin tokens => desconocido sin total de sesión", () => {
  const partial = { data: [
    { info: { id: "a1", role: "assistant", finish: "tool-calls", tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] },
    { info: { id: "a2", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "final sin telemetría" }] }
  ]};
  assert.equal(extractOpenCodeTokenUsage(partial), null);
});

test("telemetría P2: parcial por mensajes se concilia con el total oficial de sesión", () => {
  const partial = { data: [
    { info: { id: "a1", role: "assistant", finish: "tool-calls", tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] },
    { info: { id: "a2", role: "assistant", finish: "stop" }, parts: [] }
  ]};
  const session = { data: { tokens: { input: 260, output: 55, reasoning: 5, cache: { read: 70, write: 0 } }, cost: 0 } };
  const usage = extractOpenCodeTokenUsage(partial, session);
  assert.equal(usage?.source, "session");
  assert.equal(usage?.inputTokens, 260);
  assert.equal(usage?.cacheReadTokens, 70);
});

test("telemetría P2: suma de mensajes distinta del total de sesión => manda la sesión", () => {
  const session = { data: { tokens: { input: 9999, output: 295, reasoning: 709, cache: { read: 6888, write: 0 } }, cost: 0 } };
  const usage = extractOpenCodeTokenUsage(realMessages, session);
  assert.equal(usage?.source, "session");
  assert.equal(usage?.inputTokens, 9999);
});

test("telemetría P2: sin id se deduplica por huella del turno", () => {
  const msg = { info: { role: "assistant", finish: "tool-calls", cost: 0, tokens: { input: 50, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] };
  const usage = extractOpenCodeTokenUsage({ data: [msg, msg] });
  assert.equal(usage?.inputTokens, 50);
  assert.equal(usage?.messagesCounted, 1);
});

test("telemetría P2: agregados que desbordan enteros seguros => null", () => {
  const big = { data: [
    { info: { id: "b1", role: "assistant", finish: "tool-calls", tokens: { input: 9007199254740991, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] },
    { info: { id: "b2", role: "assistant", finish: "stop", tokens: { input: 5, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] }
  ]};
  assert.equal(extractOpenCodeTokenUsage(big), null);
});

test("toolCalls P1: forma v1 parts[].tool (captura real RC8)", () => {
  assert.deepEqual(countOpenCodeToolCalls(realMessages), { read: 1 });
});

test("toolCalls P1: forma v2 content[] SessionMessageAssistantTool (name)", () => {
  const v2 = { data: [
    { id: "m1", type: "user", content: [{ type: "text", text: "edita" }] },
    { id: "m2", type: "assistant", agent: "build", content: [
      { type: "text", text: "voy" },
      { type: "tool", id: "c1", name: "read", state: { type: "completed" } },
      { type: "tool", id: "c2", name: "edit", state: { type: "completed" } },
      { type: "tool", id: "c3", name: "edit", state: { type: "completed" } }
    ] }
  ] };
  assert.deepEqual(countOpenCodeToolCalls(v2), { read: 1, edit: 2 });
  assert.deepEqual(countOpenCodeToolCalls([...v2.data]), { read: 1, edit: 2 });
});

test("toolCalls P1: sin partes válidas es {} (jamás inventar)", () => {
  assert.deepEqual(countOpenCodeToolCalls({ data: [] }), {});
  assert.deepEqual(countOpenCodeToolCalls(null), {});
  assert.deepEqual(countOpenCodeToolCalls({ data: [{ content: [{ type: "tool" }, { type: "tool", name: 3 }] }] }), {});
});
