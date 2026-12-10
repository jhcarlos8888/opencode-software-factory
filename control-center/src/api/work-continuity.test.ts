import assert from "node:assert/strict";
import { test } from "node:test";
import { composeWorkContinuity, CONTINUITY_LIMIT } from "./work-continuity.js";

test("long diagnostic logs do not displace recent user messages or agent deliverables", () => {
  const objective = "INVESTIGA SOAP\n" + "LOG ".repeat(6000);
  const messages = [
    { role: "user", roundNumber: 1, content: objective },
    { role: "assistant", roundNumber: 1, content: "OLD ANSWER" },
    { role: "user", roundNumber: 2, content: "EXACT REQUEST PLEASE" },
    { role: "assistant", roundNumber: 2, content: "FINAL XML <Envelope/> AND CURL" }
  ];
  const context = composeWorkContinuity({ id: "thread", projectPath: "/example", objective }, messages, "OPERATION ".repeat(10000));
  assert.ok(context.length <= CONTINUITY_LIMIT);
  assert.ok(context.includes("INVESTIGA SOAP"));
  assert.ok(context.includes("EXACT REQUEST PLEASE"));
  assert.ok(context.includes("FINAL XML <Envelope/> AND CURL"));
  assert.ok(context.indexOf("FINAL XML") < context.indexOf("OPERATION"));
  assert.equal(context.match(/INVESTIGA SOAP/g)?.length, 1);
  assert.match(context, /Fragmento omitido/);
});
