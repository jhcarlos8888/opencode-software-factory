import assert from "node:assert/strict";
import { test } from "node:test";
import { extractOpenCodeTokenUsage } from "./orchestration.js";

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
