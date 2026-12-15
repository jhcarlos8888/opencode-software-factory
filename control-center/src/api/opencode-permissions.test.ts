import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildNativePermissionRules,
  buildNativeReadOnlyPermissionRules,
  resolveEffectivePermissionProfile,
  roleCappedPermissionProfile
} from "./opencode-permissions.js";
import { OPENCODE_SENSITIVE_PATH_GLOBS } from "./filesystem-guards.js";

// Resolución de permisos efectivos por intersección (P0): rol ∩ asignación ∩
// tarea ∩ autorización humana ∩ grant sandbox. Sin inferencia: funciones puras.

test("consultivos: asignación workspace-write se recorta a read-only por rol", () => {
  for (const agentId of ["architect", "reverse", "reviewer", "cloud-arbiter"]) {
    assert.equal(roleCappedPermissionProfile(agentId, "workspace-write"), "read-only", agentId);
    const r = resolveEffectivePermissionProfile({ agentId, assignmentProfile: "workspace-write", humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
    assert.equal(r.profile, "read-only", agentId);
    assert.equal(r.mayEdit, false, agentId);
  }
});

test("tester acotado: read-only y edición bloqueada por rol", () => {
  assert.equal(roleCappedPermissionProfile("tester", "workspace-write"), "read-only");
  const r = resolveEffectivePermissionProfile({ agentId: "tester", assignmentProfile: "workspace-write", taskNature: "test", requiresEdit: true, humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
  assert.equal(r.blocked, true);
  assert.match(r.blockReason ?? "", /capacidad de edición por rol/);
});

test("writer con intersección completa (asignación ww + humano + grant rw) puede editar", () => {
  for (const agentId of ["build", "implementer"]) {
    const r = resolveEffectivePermissionProfile({ agentId, assignmentProfile: "workspace-write", taskNature: "write", humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
    assert.equal(r.blocked, false, agentId);
    assert.equal(r.profile, "workspace-write", agentId);
    assert.equal(r.mayEdit, true, agentId);
  }
});

test("grant ro jamás se convierte en rw: edición exigida se bloquea antes de inferencia", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "workspace-write", requiresEdit: true, humanAuthorized: true, sandboxGrantAccess: "ro", sandboxRequired: true });
  assert.equal(r.blocked, true);
  assert.match(r.blockReason ?? "", /jamás se convierte/);
  const sinGrant = resolveEffectivePermissionProfile({ agentId: "implementer", assignmentProfile: "workspace-write", taskNature: "write", humanAuthorized: true, sandboxGrantAccess: null, sandboxRequired: true });
  assert.equal(sinGrant.blocked, true);
});

test("sin autorización humana la edición se bloquea aunque haya grant rw", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "workspace-write", taskNature: "write", humanAuthorized: false, sandboxGrantAccess: "rw", sandboxRequired: true });
  assert.equal(r.blocked, true);
  assert.match(r.blockReason ?? "", /autorización humana/);
});

test("asignación read-only bloquea la edición del writer", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "read-only", taskNature: "write", humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
  assert.equal(r.blocked, true);
  assert.match(r.blockReason ?? "", /asignación autoritativa no autoriza escritura/);
});

test("tarea de lectura degrada al writer a mínimo privilegio", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "workspace-write", taskNature: "read", humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
  assert.equal(r.profile, "read-only");
  assert.equal(r.mayEdit, false);
});

test("declaración contradictoria lectura+edición bloquea", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "workspace-write", taskNature: "read", requiresEdit: true, humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
  assert.equal(r.blocked, true);
});

test("writer sin exigencia de edición y grant ro bajo sandbox: degrada, no bloquea", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "workspace-write", humanAuthorized: true, sandboxGrantAccess: "ro", sandboxRequired: true });
  assert.equal(r.blocked, false);
  assert.equal(r.profile, "read-only");
});

test("perfil inválido en asignación: fail-closed a read-only", () => {
  const r = resolveEffectivePermissionProfile({ agentId: "build", assignmentProfile: "todo-permitido", humanAuthorized: true, sandboxGrantAccess: "rw", sandboxRequired: true });
  assert.equal(r.profile, "read-only");
  assert.equal(r.mayEdit, false);
});

test("reglas nativas workspace-write: edit allow pero rutas sensibles deny DESPUÉS (last-match)", () => {
  const rules = buildNativePermissionRules("workspace-write");
  const editStar = rules.findIndex(x => x.action === "edit" && x.resource === "*" && x.effect === "allow");
  assert.ok(editStar >= 0);
  for (const glob of OPENCODE_SENSITIVE_PATH_GLOBS) {
    const denyIdx = rules.findIndex(x => x.action === "edit" && x.resource === glob && x.effect === "deny");
    assert.ok(denyIdx > editStar, glob);
  }
  for (const action of ["shell", "subagent", "task", "external_directory", "lsp"]) {
    assert.ok(rules.some(x => x.action === action && x.resource === "*" && x.effect === "deny"), action);
  }
});

test("reglas nativas read-only conservan la denegación total de mutación", () => {
  const rules = buildNativeReadOnlyPermissionRules();
  for (const action of ["edit", "write", "patch", "shell"]) {
    assert.ok(rules.some(x => x.action === action && x.resource === "*" && x.effect === "deny"), action);
    assert.ok(!rules.some(x => x.action === action && x.effect === "allow"), action);
  }
});

test("approval-required en serve nativo = fail-closed read-only (sin canal de aprobación)", () => {
  assert.deepEqual(buildNativePermissionRules("approval-required"), buildNativeReadOnlyPermissionRules());
});
