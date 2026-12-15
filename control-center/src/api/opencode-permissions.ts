import { OPENCODE_SENSITIVE_PATH_GLOBS } from "./filesystem-guards.js";

export type OpenCodePermissionProfile = "read-only" | "workspace-write" | "approval-required";
export type PermissionEffect = "allow" | "ask" | "deny";
export interface OpenCodePermissionRule {
  action: string;
  resource: string;
  effect: PermissionEffect;
}

/**
 * Session-level OpenCode permissions override broad factory/user config rules.
 * Therefore every hard boundary must be present here as well as in
 * opencode.json. Native filesystem discovery is deliberately disabled because
 * V2 authorizes Glob by pattern and Grep by regex rather than by search path.
 */
export function buildOpenCodePermissionRules(
  profile: OpenCodePermissionProfile, sourceOnly = false, focused = false
): OpenCodePermissionRule[] {
  const rules: OpenCodePermissionRule[] = [
    { action: "*", resource: "*", effect: "ask" },
    { action: "skill", resource: "*", effect: "allow" },
    { action: "factory_filesystem_*", resource: "*", effect: "allow" }
  ];

  if (profile === "read-only") {
    for (const action of ["edit", "write", "patch", "shell", "subagent"]) {
      rules.push({ action, resource: "*", effect: "deny" });
    }
  } else if (profile === "workspace-write") {
    for (const action of ["edit", "write", "patch"]) {
      rules.push({ action, resource: "*", effect: "allow" });
    }
    rules.push({ action: "shell", resource: "*", effect: "ask" });
    rules.push({ action: "subagent", resource: "*", effect: "deny" });
  } else if (profile === "approval-required") {
    for (const action of ["edit", "write", "patch", "shell", "subagent"]) {
      rules.push({ action, resource: "*", effect: "ask" });
    }
  }

  // Hard boundaries are appended after profile rules: OpenCode V2 uses
  // last-match-wins evaluation.
  for (const action of ["read", "glob", "grep", "list", "lsp", "external_directory"]) {
    rules.push({ action, resource: "*", effect: "deny" });
  }
  for (const resource of OPENCODE_SENSITIVE_PATH_GLOBS) {
    for (const action of ["edit", "write", "patch"]) {
      rules.push({ action, resource, effect: "deny" });
    }
  }

  // Direct destructive/process-control operations must not rely on a
  // permission event being delivered to the polling auditor. These are
  // native defense-in-depth patterns, not an OS sandbox.
  for(const executable of ["rm","rmdir","shred","kill","pkill","killall","fuser","sudo","su","doas","shutdown","reboot","poweroff","halt","mkfs","dd","wipefs","truncate"]){
    for(const resource of [executable,executable+" *","*/"+executable,"*/"+executable+" *"])
      rules.push({action:"shell",resource,effect:"deny"});
  }
  for(const resource of ["systemctl stop *","systemctl restart *","systemctl --user stop *","systemctl --user restart *","git clean *","git reset --hard *","git push --force *","docker system prune *"])
    rules.push({action:"shell",resource,effect:"deny"});

  if (focused) {
    return [{action:"*",resource:"*",effect:"deny"},
      ...["list_files","read_file","search_text"].map(name=>({action:"factory_filesystem_"+name,resource:"*",effect:"allow" as const}))];
  }
  if (sourceOnly) {
    // The audit has no authority for arbitrary tools, external MCP resources,
    // web calls, process execution or mutation. The factory MCP itself checks paths.
    return [
      { action: "*", resource: "*", effect: "deny" },
      { action: "skill", resource: "*", effect: "allow" },
      ...["list_files", "read_file", "search_text", "summarize_junit"].map(
        name => ({ action: "factory_filesystem_" + name, resource: "*", effect: "allow" as const })),
    ];
  }
  return rules;
}

/**
 * Reglas SOLO para los servidores `serve` nativos del delegate/audit, que se
 * lanzan SIN el MCP factory_filesystem adjunto (ese adjunto existe únicamente
 * en el runtime del control-center). Con las reglas focused (deny * + solo
 * factory_filesystem_*) la sesión quedaba sin ninguna herramienta usable:
 * el modelo no podía leer ni siquiera con las nativas y los turnos reales
 * morían (vacío / free-limit del proveedor) — defecto reproducido en la
 * aceptación §2. Aquí se permite la disciplina nativa de solo lectura
 * (read/glob/grep/list) con denegación explícita de rutas sensibles y de
 * toda mutación/ejecución/delegación; el sandbox bwrap de solo lectura sigue
 * siendo la frontera primaria cuando hay grant.
 */
export function buildNativeReadOnlyPermissionRules(): OpenCodePermissionRule[] {
  return buildNativePermissionRules("read-only");
}

/**
 * Reglas para los servidores `serve` nativos según el perfil EFECTIVO ya
 * resuelto por resolveEffectivePermissionProfile (intersección). El perfil
 * workspace-write permite edit/write/patch SOLO vía estas reglas de sesión:
 * la frontera real sigue siendo el bind rw/ro del sandbox bwrap (un grant ro
 * degrada el perfil a read-only ANTES de crear la sesión) y las rutas
 * sensibles se deniegan DESPUÉS de los allow (OpenCode V2: last-match-wins).
 * Nunca shell/subagent/task/external_directory/lsp en el serve nativo: sin
 * shell arbitrario y sin salida del proyecto. `approval-required` no tiene
 * canal de aprobación en el serve nativo ⇒ fail-closed a solo lectura.
 */
export function buildNativePermissionRules(profile: OpenCodePermissionProfile): OpenCodePermissionRule[] {
  if (profile !== "workspace-write") return buildNativeReadOnlyRules();
  const rules: OpenCodePermissionRule[] = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "skill", resource: "*", effect: "allow" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "list", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "allow" },
    { action: "write", resource: "*", effect: "allow" },
    { action: "patch", resource: "*", effect: "allow" }
  ];
  for (const resource of OPENCODE_SENSITIVE_PATH_GLOBS) {
    for (const action of ["read", "glob", "grep", "list", "edit", "write", "patch"]) {
      rules.push({ action, resource, effect: "deny" });
    }
  }
  for (const action of ["shell", "subagent", "task", "external_directory", "lsp"]) {
    rules.push({ action, resource: "*", effect: "deny" });
  }
  return rules;
}

function buildNativeReadOnlyRules(): OpenCodePermissionRule[] {
  const rules: OpenCodePermissionRule[] = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "skill", resource: "*", effect: "allow" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "list", resource: "*", effect: "allow" }
  ];
  for (const resource of OPENCODE_SENSITIVE_PATH_GLOBS) {
    for (const action of ["read", "glob", "grep", "list", "edit", "write", "patch"]) {
      rules.push({ action, resource, effect: "deny" });
    }
  }
  for (const action of ["edit", "write", "patch", "shell", "subagent", "task", "external_directory", "lsp"]) {
    rules.push({ action, resource: "*", effect: "deny" });
  }
  return rules;
}

export type SpecialistRoleCap = "consultive" | "writer" | "tester";

/** Capacidad máxima por rol: los consultivos jamás mutan; tester verifica
 *  (ejecuta el harness autorizado, no edita ni abre shell en el ejecutor). */
export function specialistRoleCap(agentId: string): SpecialistRoleCap {
  if (agentId === "build" || agentId === "implementer") return "writer";
  if (agentId === "tester") return "tester";
  return "consultive";
}

/** Perfil persistido en el snapshot de la ronda: asignación autoritativa
 *  recortada por el rol (los consultivos y tester quedan read-only aunque
 *  la asignación global diga workspace-write). Jamás al revés. */
export function roleCappedPermissionProfile(agentId: string, assignmentProfile: string): OpenCodePermissionProfile {
  if (specialistRoleCap(agentId) !== "writer") return "read-only";
  return assignmentProfile === "workspace-write" || assignmentProfile === "approval-required" ? assignmentProfile : "read-only";
}

export interface EffectivePermissionInput {
  agentId: string;
  assignmentProfile: string;
  taskNature?: "read" | "write" | "test";
  requiresEdit?: boolean;
  humanAuthorized: boolean;
  sandboxGrantAccess: "ro" | "rw" | null;
  sandboxRequired: boolean;
}

export interface EffectivePermissionResolution {
  profile: OpenCodePermissionProfile;
  mayEdit: boolean;
  blocked: boolean;
  blockReason: string | null;
  reasons: string[];
}

/**
 * Resolución de permisos EFECTIVOS por intersección (configuración
 * autoritativa ∩ rol ∩ naturaleza de la tarea ∩ autorización humana ∩
 * grant del sandbox ∩ herramientas del serve nativo). Pura y determinista:
 * el llamador la ejecuta ANTES de reservar presupuesto; si bloquea, no hay
 * inferencia. Un grant ro jamás se convierte en rw: sin rw vigente la
 * edición real se bloquea (tarea que la exige) o degrada a read-only.
 */
export function resolveEffectivePermissionProfile(input: EffectivePermissionInput): EffectivePermissionResolution {
  const reasons: string[] = [];
  const cap = specialistRoleCap(input.agentId);
  const valid: OpenCodePermissionProfile[] = ["read-only", "workspace-write", "approval-required"];
  let profile: OpenCodePermissionProfile = valid.includes(input.assignmentProfile as OpenCodePermissionProfile)
    ? (input.assignmentProfile as OpenCodePermissionProfile) : "read-only";
  if (!valid.includes(input.assignmentProfile as OpenCodePermissionProfile)) reasons.push("asignación con perfil inválido («" + input.assignmentProfile + "»): fail-closed a read-only");
  if (cap === "consultive") { profile = "read-only"; reasons.push("rol consultivo (" + input.agentId + "): solo lectura"); }
  else if (cap === "tester") { profile = "read-only"; reasons.push("rol tester acotado: sin edición ni shell en el ejecutor; las pruebas las ejecuta el harness autorizado"); }
  const requiresEdit = input.requiresEdit === true || input.taskNature === "write";
  if (cap === "writer" && input.taskNature === "read" && !requiresEdit) {
    profile = "read-only";
    reasons.push("tarea de lectura: mínimo privilegio read-only aunque la asignación sea workspace-write");
  }
  if (requiresEdit) {
    const block = (why: string): EffectivePermissionResolution => { reasons.push(why); return { profile: "read-only", mayEdit: false, blocked: true, blockReason: why, reasons }; };
    if (input.taskNature === "read") return block("tarea declarada de lectura pero exige edición: declaración contradictoria");
    if (cap !== "writer") return block("el especialista " + input.agentId + " no tiene capacidad de edición por rol (" + cap + ")");
    if (input.assignmentProfile !== "workspace-write") return block("la asignación autoritativa no autoriza escritura (permissionProfile=" + input.assignmentProfile + ")");
    if (!input.humanAuthorized) return block("sin autorización humana vigente para escribir");
    if (input.sandboxRequired && input.sandboxGrantAccess !== "rw") return block("la escritura real exige grant de sandbox rw vigente bajo bwrap (el grant ro jamás se convierte automáticamente en rw; actual: " + (input.sandboxGrantAccess ?? "ninguno") + ")");
    reasons.push("edición autorizada por intersección: rol writer + asignación workspace-write + autorización humana" + (input.sandboxRequired ? " + grant rw/bwrap" : " (sin sandbox obligatorio en este modo)"));
    return { profile: "workspace-write", mayEdit: true, blocked: false, blockReason: null, reasons };
  }
  if (profile === "workspace-write" && input.sandboxRequired && input.sandboxGrantAccess !== "rw") {
    profile = "read-only";
    reasons.push("sin grant rw bajo sandbox obligatorio: degradado a read-only (sin upgrade automático ro→rw)");
  } else if (profile === "workspace-write") {
    reasons.push("writer con asignación workspace-write: edición permitida por las reglas de sesión solo dentro del proyecto y del grant");
  }
  return { profile, mayEdit: profile === "workspace-write", blocked: false, blockReason: null, reasons };
}
