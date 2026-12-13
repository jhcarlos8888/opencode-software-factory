---
description: Desactiva Software Factory para este proyecto conservando todos los datos y preferencias.
allowed-tools:
  - Bash(node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs:*)
---

# Desactivar la fábrica en este proyecto

Ejecuta únicamente el marcador de proyecto (idempotente; conserva perfil y datos para una reactivación posterior):

`node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs deactivate --project <raíz-del-proyecto>`

Después verifícalo con `node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs status --project <raíz-del-proyecto>` y muestra el resultado real (`activated: false`).

Aclara los límites honestos:
- La desactivación afecta a ESTE proyecto (misma raíz canónica, incluidos sus subdirectorios y worktrees enlazados); los demás proyectos no cambian.
- No borra estado, asignaciones, favoritos ni credenciales (eso sería otra operación humana expresa).
- En la sesión actual los MCP ya cargados siguen disponibles hasta reiniciar; en sesiones nuevas el hook SessionStart dejará de anunciar la fábrica y Claude Code se comporta con normalidad.
- La desinstalación del plugin (todas las sesiones) es `claude plugin uninstall factory@factory-local` en terminal; no la ejecutes tú.
