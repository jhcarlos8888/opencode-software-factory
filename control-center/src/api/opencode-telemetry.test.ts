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

// ===== Telemetría complementaria (trackCodeToolUsage) — P0/P2 =====
import { createHash } from "node:crypto";
import { trackCodeToolUsage } from "./orchestration.js";

// Normalización determinista de referencia (JSON canónico con claves ordenadas),
// idéntica a la usada por trackCodeToolUsage, para calcular huellas esperadas.
const canonicalize = (v: unknown): string => {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort)
      : x && typeof x === "object" ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, sort((x as Record<string, unknown>)[k])]))
      : x;
  return JSON.stringify(sort(v));
};
const fingerprintOf = (arg: unknown): string =>
  createHash("sha256").update(canonicalize(arg), "utf8").digest("hex").slice(0, 16);

test("toolTelemetry P0: forma v1 con agente y state.input ⇒ huella completa", () => {
  const arg = { path: "src/a.ts", limit: 5 };
  const payload = { data: [
    { info: { id: "m1", role: "assistant", agent: "build" }, parts: [
      { type: "tool", tool: "read", state: { input: arg, status: "completed" } }
    ] }
  ]};
  const t = trackCodeToolUsage(payload);
  // La forma v1 no declara identidad de llamada ⇒ telemetría parcial honesta.
  assert.equal(t.telemetryStatus, "partial");
  assert.deepEqual(t.identities, { build: ["read"] });
  assert.deepEqual(t.calls, { read: 1 });
  assert.equal(t.totalCalls, 1);
  assert.equal(t.duplicates, 0);
  assert.deepEqual(t.unique_count, { "build:read": 1 });
  assert.deepEqual(t.repeat_count, { "build:read": 0 });
  assert.deepEqual(t.fingerprints, { "build:read": [fingerprintOf(arg)] });
  assert.deepEqual(t.progress, { "build:read": false });
  assert.deepEqual(t.missing_telemetry, { "build:read": true });
  assert.deepEqual(t.unknown, { withoutIdentity: 1, withoutArgument: 0, withoutResult: 0, withoutFingerprint: 0 });
  // La huella nunca contiene el argumento crudo.
  assert.ok(!JSON.stringify(t).includes(canonicalize(arg)));
  assert.match(t.fingerprints["build:read"]![0]!, /^[0-9a-f]{16}$/);
});

test("toolTelemetry P0: forma v2 con id/callID y state.input ⇒ identidad reconocida", () => {
  const arg = { pattern: "factory", glob: "*.ts" };
  const payload = { data: [
    { id: "m2", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c1", callID: "call-1", name: "grep", state: { input: arg, status: "completed" } }
    ] }
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "complete");
  assert.deepEqual(t.identities, { build: ["grep"] });
  assert.deepEqual(t.calls, { grep: 1 });
  assert.equal(t.unknown.withoutIdentity, 0);
  assert.deepEqual(t.fingerprints, { "build:grep": [fingerprintOf(arg)] });
  assert.ok(!JSON.stringify(t).includes("factory"));
});

test("toolTelemetry P2: argumentos distintos ⇒ huellas distintas y unique_count distinto", () => {
  const argA = { pattern: "alfa" };
  const argB = { pattern: "beta" };
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c1", name: "grep", state: { input: argA, status: "completed" } },
      { type: "tool", id: "c2", name: "grep", state: { input: argB, status: "completed" } }
    ] }
  ]};
  const t = trackCodeToolUsage(payload);
  const fps = t.fingerprints["build:grep"]!;
  assert.equal(fps.length, 2);
  assert.notEqual(fps[0], fps[1]);
  assert.deepEqual(t.fingerprints, { "build:grep": [fingerprintOf(argA), fingerprintOf(argB)] });
  assert.deepEqual(t.unique_count, { "build:grep": 2 });
  assert.deepEqual(t.repeat_count, { "build:grep": 0 });
  // Progreso: huellas nuevas a lo largo del orden de mensajes.
  assert.deepEqual(t.progress, { "build:grep": true });
  assert.deepEqual(t.calls, { grep: 2 });
});

test("toolTelemetry P2: repetición exacta (misma herramienta+huella) ⇒ repeat detectado y huella igual", () => {
  const arg = { path: "README.md" };
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c1", name: "read", state: { input: arg, status: "completed" } },
      { type: "tool", id: "c2", name: "read", state: { input: { path: "README.md" }, status: "completed" } }
    ] }
  ]};
  const t = trackCodeToolUsage(payload);
  assert.deepEqual(t.calls, { read: 2 });
  assert.deepEqual(t.unique_count, { "build:read": 1 });
  assert.deepEqual(t.repeat_count, { "build:read": 1 });
  assert.deepEqual(t.fingerprints, { "build:read": [fingerprintOf(arg)] });
  assert.deepEqual(t.progress, { "build:read": false });
});

test("toolTelemetry P0: eventos/mensajes duplicados no duplican el conteo", () => {
  const withId = { id: "m1", type: "assistant", agent: "build", content: [
    { type: "tool", id: "c1", name: "read", state: { input: { path: "p" }, status: "completed" } }
  ]};
  const t1 = trackCodeToolUsage({ data: [withId, withId] });
  assert.deepEqual(t1.calls, { read: 1 });
  assert.equal(t1.totalCalls, 1);
  assert.equal(t1.duplicates, 1);
  const withoutId = { id: "m3", type: "assistant", agent: "build", parts: [
    { type: "tool", tool: "edit", argument: { path: "q" } }
  ]};
  const t2 = trackCodeToolUsage({ data: [withoutId, withoutId] });
  assert.deepEqual(t2.calls, { edit: 1 });
  assert.equal(t2.totalCalls, 1);
  assert.equal(t2.duplicates, 1);
});

test("toolTelemetry P2: datos ausentes ⇒ sin huella fabricada, missing/unknown verdadero", () => {
  const rawArg = "SECRETO-RAW-ARG-123";
  const payload = { data: [
    { id: "m4", type: "assistant", content: [
      { type: "tool", name: "shell" },
      { type: "tool", name: "read", state: { input: { path: "r" } } },
      { type: "tool", id: "c9", name: "grep", state: { input: rawArg, status: "completed" } }
    ] }
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "partial");
  assert.deepEqual(t.calls, { shell: 1, read: 1, grep: 1 });
  // shell: sin argumento, sin identidad y sin resultado ⇒ sin huella alguna.
  // read: argumento presente (huella calculada) pero sin identidad ni resultado.
  // grep: llamada completa (identidad + argumento + resultado) con huella.
  assert.deepEqual(t.fingerprints, {
    "unknown:read": [fingerprintOf({ path: "r" })],
    "unknown:grep": [fingerprintOf(rawArg)]
  });
  assert.deepEqual(t.unique_count, { "unknown:read": 1, "unknown:grep": 1 });
  assert.deepEqual(t.missing_telemetry, { "unknown:shell": true, "unknown:read": true });
  assert.deepEqual(t.unknown, { withoutIdentity: 2, withoutArgument: 1, withoutResult: 2, withoutFingerprint: 0 });
  // El argumento crudo jamás aparece en la salida (solo huella).
  assert.ok(!JSON.stringify(t).includes(rawArg));
});

test("toolTelemetry P2: sin evidencia de llamadas ⇒ estado empty explícito", () => {
  const t = trackCodeToolUsage({ data: [] });
  assert.equal(t.telemetryStatus, "empty");
  assert.equal(t.totalCalls, 0);
  assert.deepEqual(t.calls, {});
  assert.deepEqual(t.identities, {});
  assert.deepEqual(t.unknown, { withoutIdentity: 0, withoutArgument: 0, withoutResult: 0, withoutFingerprint: 0 });
  assert.equal(trackCodeToolUsage(null).telemetryStatus, "empty");
});

test("toolTelemetry P0: argumento con referencia circular ⇒ sin huella fabricada", () => {
  const circular: Record<string, unknown> = { path: "circular.json" };
  circular.self = circular;
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c1", name: "read", state: { input: circular, status: "completed" } }
    ]}
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "partial");
  assert.deepEqual(t.calls, { read: 1 });
  assert.equal(t.unknown.withoutArgument, 0);
  assert.equal(t.unknown.withoutIdentity, 0);
  assert.equal(t.unknown.withoutFingerprint, 1);
  assert.deepEqual(t.fingerprints, {});
  assert.deepEqual(t.unique_count, {});
  assert.deepEqual(t.missing_telemetry, { "build:read": true });
});

test("toolTelemetry P0: argumento más profundo que el límite (32) ⇒ sin huella fabricada", () => {
  let deep: unknown = { leaf: "ok" };
  for (let i = 0; i < 33; i++) deep = { a: deep };  // hoja a profundidad 33 > 32
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c1", name: "read", state: { input: deep, status: "completed" } }
    ]}
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "partial");
  assert.deepEqual(t.fingerprints, {});
  assert.deepEqual(t.unique_count, {});
  assert.equal(t.unknown.withoutArgument, 0);
  assert.equal(t.unknown.withoutFingerprint, 1);
});

test("toolTelemetry P0: anidado profundo dentro del límite ⇒ huella estable y presente", () => {
  let nested: unknown = { leaf: "ok" };
  for (let i = 0; i < 31; i++) nested = { a: nested };  // hoja a profundidad 31 ≤ 32
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c1", name: "read", state: { input: nested, status: "completed" } }
    ]}
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "complete");
  assert.deepEqual(t.fingerprints, { "build:read": [fingerprintOf(nested)] });
  assert.deepEqual(t.unique_count, { "build:read": 1 });
  assert.equal(t.unknown.withoutFingerprint, 0);
  // Estable: la misma estructura produce la misma huella.
  assert.deepEqual(trackCodeToolUsage(payload).fingerprints, t.fingerprints);
});

test("toolCalls P1: ignora agente, identidad y argumentos; solo nombres y conteos", () => {
  const mixed = { data: [
    { info: { id: "m1", role: "assistant", agent: "build" }, parts: [
      { type: "tool", tool: "read", state: { input: { path: "a" }, status: "completed" }, argument: "RAW-IGNORED" }
    ] },
    { id: "m2", type: "assistant", agent: "tester", content: [
      { type: "tool", id: "c1", callID: "call-9", name: "edit", state: { input: { path: "b" }, status: "completed" } },
      { type: "tool", name: "edit", state: { input: { path: "c" }, status: "completed" } }
    ] }
  ]};
  assert.deepEqual(countOpenCodeToolCalls(mixed), { read: 1, edit: 2 });
  // Sin claves de huella/agente (contrato restaurado: Record nombre→conteo).
  assert.ok(Object.keys(countOpenCodeToolCalls(mixed)).every((k) => !k.includes(":")));
  assert.ok(!JSON.stringify(countOpenCodeToolCalls(mixed)).includes("RAW-IGNORED"));
});

// ===== Endurecimiento: claves especiales de prototipo =====
// Los literales { "__proto__": x } cambian el prototipo y no crean la clave;
// JSON.parse SÍ crea la propiedad propia, así que se usa para los esperados.

test("toolCalls P1: nombres especiales (constructor/toString/__proto__) cuentan como datos", () => {
  const payload = { data: [
    { id: "m1", type: "assistant", content: [
      { type: "tool", id: "c1", name: "constructor" },
      { type: "tool", id: "c2", name: "toString" },
      { type: "tool", id: "c3", name: "__proto__" },
      { type: "tool", id: "c4", name: "constructor" }
    ]}
  ]};
  const counts = countOpenCodeToolCalls(payload);
  assert.deepEqual(counts, JSON.parse('{"constructor":2,"toString":1,"__proto__":1}'));
  // Sin herencia: todas las claves son PROPIAS y los valores números finitos
  // (una lectura contaminada de Object.prototype daría funciones o NaN).
  assert.ok(Object.keys(counts).every((k) => Object.hasOwn(counts, k)));
  assert.ok(Object.values(counts).every((v) => typeof v === "number" && Number.isFinite(v)));
});

test("toolTelemetry P0: agente __proto__ y herramientas constructor/toString no rompen ni contaminan", () => {
  const argA = { path: "p" };
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "__proto__", content: [
      { type: "tool", id: "c1", name: "constructor", state: { input: argA, status: "completed" } },
      { type: "tool", id: "c2", name: "toString", state: { input: argA, status: "completed" } }
    ]},
    { id: "m2", type: "assistant", agent: "build", content: [
      { type: "tool", id: "c3", name: "__proto__", state: { input: { path: "q" }, status: "completed" } }
    ]}
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "complete");
  assert.deepEqual(t.calls, JSON.parse('{"constructor":1,"toString":1,"__proto__":1}'));
  // El agente "__proto__" es una clave de datos: identities no explota en
  // .includes y mantiene su lista completa de herramientas.
  assert.deepEqual(t.identities, JSON.parse('{"__proto__":["constructor","toString"],"build":["__proto__"]}'));
  assert.deepEqual(t.unique_count, JSON.parse('{"__proto__:constructor":1,"__proto__:toString":1,"build:__proto__":1}'));
  assert.deepEqual(t.repeat_count, JSON.parse('{"__proto__:constructor":0,"__proto__:toString":0,"build:__proto__":0}'));
  assert.deepEqual(t.progress, JSON.parse('{"__proto__:constructor":false,"__proto__:toString":false,"build:__proto__":false}'));
  assert.deepEqual(t.missing_telemetry, {});
  assert.deepEqual(t.unknown, { withoutIdentity: 0, withoutArgument: 0, withoutResult: 0, withoutFingerprint: 0 });
  // Claves propias y JSON-serializables: el roundtrip conserva los datos
  // (una propiedad heredada/prototipo se perdería o cambiaría aquí).
  const parsed = JSON.parse(JSON.stringify(t));
  assert.deepEqual(parsed.calls, t.calls);
  assert.ok(Object.hasOwn(parsed.identities, "__proto__"));
});

test("toolTelemetry P0: argumento no serializable (undefined/función/símbolo) ⇒ sin huella fabricada", () => {
  const noop = () => {};
  const payload = { data: [
    { id: "m1", type: "assistant", agent: "build", content: [
      // undefined en state.input ⇒ NO hay evidencia de argumento (sin dato).
      { type: "tool", id: "c1", name: "read", state: { status: "completed" } },
      // función ⇒ serialización imposible: se invalida TODA la cadena,
      // jamás una huella parcial fabricada.
      { type: "tool", id: "c2", name: "edit", state: { input: noop, status: "completed" } },
      // símbolo ⇒ igualmente imposible de serializar de forma estable.
      { type: "tool", id: "c3", name: "grep", state: { input: Symbol("s"), status: "completed" } }
    ]}
  ]};
  const t = trackCodeToolUsage(payload);
  assert.equal(t.telemetryStatus, "partial");
  assert.deepEqual(t.calls, { read: 1, edit: 1, grep: 1 });
  assert.deepEqual(t.fingerprints, {});
  assert.deepEqual(t.unique_count, {});
  assert.deepEqual(t.missing_telemetry, { "build:read": true, "build:edit": true, "build:grep": true });
  // undefined ⇒ withoutArgument (no hay argumento que serializar);
  // función y símbolo ⇒ withoutFingerprint (argumento presente, huella no).
  assert.deepEqual(t.unknown, { withoutIdentity: 0, withoutArgument: 1, withoutResult: 0, withoutFingerprint: 2 });
  // La salida es JSON-serializable (Symbol en el fixture no viaja en ella).
  const parsed = JSON.parse(JSON.stringify(t));
  assert.deepEqual(parsed.calls, t.calls);
});
