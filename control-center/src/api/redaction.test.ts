import { prepareHandoffOutput } from "./orchestration.js";
import { redactSecrets } from "./redaction.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { safeJson, sanitizeText } from "./redaction.js";

test("text sanitization redacts bearer, basic, key-value and provider token formats", () => {
  const source = [
    "Authorization: Bearer abc.DEF-123",
    "Authorization=Basic dXNlcjpwYXNzd29yZA==",
    "api_key=sk_live_secret_value",
    "client_secret=\"quoted secret\"",
    "password: super-secret",
    "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    "sk-abcdefghijklmnopqrstuvwxyz0123456789"
  ].join(" | ");
  const sanitized = sanitizeText(source);
  assert.doesNotMatch(sanitized, /abc\.DEF-123|dXNlcjpwYXNzd29yZA==|sk_live_secret_value|quoted secret|super-secret|sk-ant-api03|sk-abcdefghijklmnopqrstuvwxyz/);
  assert.equal((sanitized.match(/\[REDACTED\]/g) ?? []).length, 7);
});

test("nested provider payloads redact secret field names and embedded secret values", () => {
  const input = {
    authorization: "Bearer should-not-survive",
    nested: {
      apiKey: "should-not-survive-either",
      prompt: "Use client_secret=hidden-value and then continue",
      messages: [{ role: "assistant", content: "token=another-hidden-value" }]
    },
    plain: "ordinary audit detail"
  };
  const safe = safeJson(input) as any;
  assert.equal(safe.authorization, "[REDACTED]");
  assert.equal(safe.nested.apiKey, "[REDACTED]");
  assert.doesNotMatch(safe.nested.prompt, /hidden-value/);
  assert.doesNotMatch(safe.nested.messages[0].content, /another-hidden-value/);
  assert.equal(safe.plain, "ordinary audit detail");
});

test("handoff redaction hides secrets without truncating long reports", () => {
  const source = "HANDOFF-TESTER-12345678\n" + "detalle técnico. ".repeat(1400) +
    "\nAuthorization: Bearer handoff-secret-token-98765";
  const redacted = redactSecrets(source);
  const handoff = prepareHandoffOutput(redacted, "HANDOFF-TESTER-12345678");
  assert.equal(handoff.truncated, false);
  assert.ok(handoff.content.length > 12000);
  assert.doesNotMatch(handoff.content, /handoff-secret-token-98765/);
  assert.match(handoff.content, /Authorization: Bearer \[REDACTED\]/);
});

test("Git remote URLs redact embedded HTTP credentials before logging", () => {
  const raw = "origin https://user:my-secret-token@github.com/example/repo.git (fetch)\norigin https://tokenonly@dev.azure.com/org/project/_git/repo (push)";
  const result = redactSecrets(raw);
  assert.ok(!result.includes("my-secret-token"));
  assert.ok(!result.includes("tokenonly"));
  assert.match(result, /https:\/\/\[REDACTED\]@github\.com\/example\/repo\.git/);
  assert.match(result, /https:\/\/\[REDACTED\]@dev\.azure\.com\/org\/project\/_git\/repo/);
});

test("SOAP credentials are redacted without losing copyable request structure or placeholders", () => {
  const xml = "<urn:password>synthetic-fixture-secret</urn:password><urn:sessionId>session-fixture</urn:sessionId><urn:password>{{sforceKey}}</urn:password>";
  assert.equal(redactSecrets(xml), "<urn:password>[REDACTED]</urn:password><urn:sessionId>[REDACTED]</urn:sessionId><urn:password>{{sforceKey}}</urn:password>");
});
