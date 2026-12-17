import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { evaluateDelegationProviderAvailability } from "./provider-availability.mts";

// Regresión RC8: con varios modelos del MISMO proveedor, la evaluación debe
// juzgar EXACTAMENTE el modelo requerido (no el primero de la lista de
// autorizados), sin vetar por el estado de otro modelo del mismo proveedor
// y sin ocultar el veto cuando el requerido es el agotado/en cooldown.
// Fixture SQLite mínimo (readOnly collector: jamás escribe).

const root = mkdtempSync(join(tmpdir(), "provider-availability-regression-"));
const dbPath = join(root, "famr.sqlite");
const db = new DatabaseSync(dbPath);
db.exec(`
  CREATE TABLE router_providers (provider_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, connection_ref TEXT);
  CREATE TABLE router_models (provider_id TEXT NOT NULL, model_id TEXT NOT NULL, exact_id TEXT NOT NULL, quota_kind TEXT, quota_json TEXT, cooldown_until TEXT, status TEXT, PRIMARY KEY (provider_id, model_id));
  CREATE TABLE router_provider_cooldowns (provider_id TEXT NOT NULL, scope_key TEXT, cooldown_until TEXT, reason TEXT, updated_at TEXT);
`);
db.prepare("INSERT INTO router_providers VALUES (?, ?, ?)").run("p", 1, "ref");
db.prepare("INSERT INTO router_providers VALUES (?, ?, ?)").run("q", 1, "ref");
function model(exact: string, quotaKind: string | null, quotaJson: string | null, status: string = "active"): void {
  const slash = exact.indexOf("/");
  const provider = exact.slice(0, slash);
  const name = exact.slice(slash + 1);
  db.prepare(
    "INSERT OR REPLACE INTO router_models (provider_id, model_id, exact_id, quota_kind, quota_json, cooldown_until, status) VALUES (?, ?, ?, ?, ?, NULL, ?)"
  ).run(provider, name, exact, quotaKind, quotaJson, status);
}
after(() => {
  try { db.close(); } catch {}
  rmSync(root, { recursive: true, force: true });
});

test("a) multi-modelo: el requerido p/a (known) se juzga a sí mismo y NO veta por p/b exhausted", () => {
  model("p/a", "known", JSON.stringify({ remaining: 10 }));
  model("p/b", "exhausted", null);
  const result = evaluateDelegationProviderAvailability({
    dbPath,
    requiredModel: "p/a",
    authorizedModels: ["p/b", "p/a"]
  });
  assert.equal(result.veto, false);
  assert.equal(result.requiredStatus, "available");
  assert.equal(result.requiredProviderId, "p");
});

test("b) dirección inversa: el requerido p/a (exhausted) SÍ veta aunque p/b esté sano", () => {
  model("p/a2", "exhausted", null);
  model("p/b2", "known", JSON.stringify({ remaining: 10 }));
  const result = evaluateDelegationProviderAvailability({
    dbPath,
    requiredModel: "p/a2",
    authorizedModels: ["p/b2", "p/a2"]
  });
  assert.equal(result.veto, true);
  assert.equal(result.requiredStatus, "exhausted");
  assert.equal(result.requiredProviderId, "p");
});

test("c) cuota desconocida del requerido NO veta (estado unknown, consultivo)", () => {
  model("p/c", null, null);
  const result = evaluateDelegationProviderAvailability({
    dbPath,
    requiredModel: "p/c",
    authorizedModels: ["p/c"]
  });
  assert.equal(result.veto, false);
  assert.equal(result.requiredStatus, "unknown");
  assert.equal(result.requiredProviderId, "p");
});

test("d) cooldown futuro explícito del proveedor requerido VETA aunque otro modelo esté sano", () => {
  const future = new Date(Date.now() + 365 * 86400000).toISOString();
  db.prepare(
    "INSERT INTO router_provider_cooldowns (provider_id, scope_key, cooldown_until, reason, updated_at) VALUES (?, ?, ?, ?, ?)"
  ).run("p", "account:test", future, "test-cooldown", new Date().toISOString());
  model("p/a3", "known", JSON.stringify({ remaining: 10 }));
  model("p/b3", "known", JSON.stringify({ remaining: 10 }));
  const result = evaluateDelegationProviderAvailability({
    dbPath,
    requiredModel: "p/a3",
    authorizedModels: ["p/b3", "p/a3"]
  });
  assert.equal(result.veto, true);
  assert.equal(result.requiredStatus, "cooldown");
  assert.equal(result.requiredProviderId, "p");
});

test("e) el requerido AUSENTE de authorizedModels conserva su pin: un exhausted SÍ veta", () => {
  // Defecto residual RC8: con el código anterior el pin p/z quedaba filtrado
  // por el filtro de autorizados (p/z ∉ authorizedModels), el colector no
  // veía filas ⇒ unknown y veto false, ocultando la cuota agotada del modelo
  // que se iba a delegar.
  // Estado de fixture: se elimina el cooldown a nivel de proveedor insertado
  // por el caso anterior (aquí el veto debe proceder de la cuota agotada).
  db.prepare("DELETE FROM router_provider_cooldowns").run();
  model("p/z", "exhausted", null);
  model("p/ok", "known", JSON.stringify({ remaining: 10 }));
  const result = evaluateDelegationProviderAvailability({
    dbPath,
    requiredModel: "p/z",
    authorizedModels: ["p/ok"]
  });
  assert.equal(result.veto, true);
  assert.equal(result.requiredStatus, "exhausted");
  assert.equal(result.requiredProviderId, "p");
});
