# Software Factory — Claude Native Edition (plugin `factory`)

Claude Code es el único coordinador. Este plugin añade 7 subagentes consultivos, 19 comandos `/factory:*`, 3 skills invocables (`plan`, `status`, `workflow`) + 13 de referencia, 9 servidores MCP (6 internos: filesystem, planner, ledger, delegate, audit, router con FAMR; externos oficiales: context7 para documentación de librerías, playwright en perfil aislado para navegador con lanzador portable sin descargas, y rea_lite —adaptador propio sobre la CLI oficial de REA con 5 herramientas estáticas confinadas al proyecto; REA completo se usa por su CLI oficial — coste de esquemas MCP medido ~489k tokens, inviable como base; el Auditor clasifica sus 170 herramientas si el operador registra el servidor) y un auditor determinista por hooks.

Estado real (2026-12-12, Misión IV): experimental y **sin certificación integral**. Implementado y verificado por contrato/sintético (57/57): identidad upstream auténtica, consumo reconciliable, presupuesto por credencial con reserva atómica, sandbox bwrap obligatorio, contingencia sin reintentos post-envío. Verificado con proveedor real: delegación Claude vía gateway con OpenRouter gratuito (único elegible; Groq deshabilitado, NVIDIA excluido por términos), Context7 despachado por hijos delegados y auditoría Quick real ejecutando fases 1–6 (incompleta por truncamiento JSON del hunter; certificación BLOQUEADO). Pendiente: benchmark multiproveedor, cierre de auditoría/remediación, instalación marketplace certificada. Detalle Misión IV en `docs/claude-native-factory/18-mision-iv.md`. Matriz completa y niveles de evidencia en el README principal del repositorio (`README.md`); detalle técnico en `docs/claude-native-factory/14-*.md` y `15-*.md`.

La edición nativa no modifica la configuración global de Claude Code ni de OpenCode, no accede a la SQLite activa de la fábrica anterior y no activa rutas externas sin gates del operador. Los secretos viven fuera del repo (`~/.config/software-factory/secrets/providers.env`, 600) y se aprovisionan con `scripts/provision-provider-secrets.py`.

## Install (user-initiated, reversible)

The build artifact is a local marketplace:

```
claude plugin marketplace add <path-to-repo>/native/dist
claude plugin install factory@factory-local
```

Actualizar (tras reconstruir y validar): `claude plugin marketplace update factory-local` y `claude plugin update factory@factory-local`; reinicia Claude Code.

Uninstall / rollback (conserva datos):

```
claude plugin uninstall factory@factory-local --keep-data
claude plugin marketplace remove factory-local
```

Para validar sin instalar nada (sin cambios de configuración):

```
claude --plugin-dir <path-to-repo>/native/dist/factory
```

Nothing in this plugin installs itself, modifies user settings, or accesses the active factory database.
