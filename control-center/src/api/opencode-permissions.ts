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
