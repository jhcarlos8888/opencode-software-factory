import assert from "node:assert/strict";
import test from "node:test";
import { humanWaitTimeoutMs,humanWaitAction } from "./human-wait-deadline.js";
test("human wait timeout is bounded and never extends on polling",()=>{
  assert.equal(humanWaitTimeoutMs("bad"),300000);
  assert.equal(humanWaitTimeoutMs("0"),300000);
  assert.equal(humanWaitTimeoutMs("999"),300000);
  assert.equal(humanWaitTimeoutMs("3600001"),300000);
  assert.equal(humanWaitTimeoutMs("5000"),5000);
  const created="2026-11-28T00:00:00.000Z",start=Date.parse(created);
  assert.equal(humanWaitAction("pending",created,start+299999,300000),"wait");
  assert.equal(humanWaitAction("pending",created,start+300000,300000),"expire");
  assert.equal(humanWaitAction("responding",created,start+300000,300000),"wait");
  assert.equal(humanWaitAction("responding",created,start+330000,300000),"expire");
  for(const state of ["approved","rejected","orphaned","answered",undefined]) assert.equal(humanWaitAction(state,created,start+999999,300000),"stop");
});
