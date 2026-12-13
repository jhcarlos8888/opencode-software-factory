# Software Factory — Claude Native Edition (plugin `factory`)

Claude Code es el único coordinador. Este plugin añade 7 subagentes consultivos, 22 comandos `/factory:*`, 3 skills invocables (`plan`, `status`, `workflow`) + 13 de referencia, 9 servidores MCP (6 internos: filesystem, planner, ledger, delegate, audit, router con FAMR; externos oficiales: context7 para documentación de librerías, playwright en perfil aislado para navegador con lanzador portable sin descargas, y rea_lite —adaptador propio sobre la CLI oficial de REA con 5 herramientas estáticas confinadas al proyecto; REA completo se usa por su CLI oficial — coste de esquemas MCP medido ~489k tokens, inviable como base; el Auditor clasifica sus 170 herramientas si el operador registra el servidor) y un auditor determinista por hooks.

Estado real (2026-12-13, Misión final operativa): experimental **0.1.0-rc.8** y **sin certificación integral** (el incremento de versión no certifica; ASE bloqueado). Implementado y verificado por contrato/sintético (74/74): identidad upstream auténtica, consumo reconciliable, presupuesto por credencial con reserva atómica, sandbox bwrap obligatorio, contingencia sin reintentos post-envío. Verificado con proveedor real: delegación Claude vía gateway con OpenRouter gratuito (único elegible; Groq deshabilitado, NVIDIA excluido por términos), Context7 despachado por hijos delegados y auditoría real acotada que —tras corregir el adaptador para entregar solo el `result` terminal auténtico del SDK (Misión VI, causa raíz reproducida sintéticamente)— produjo hallazgos y cobertura parcial, quedando `incomplete` por presupuesto de validación/cooldown free/consumo desconocido puntual: **certificación BLOQUEADO**, sin remediación. Pendiente: habilitación humana de LM Studio (probado en copia aislada vía gateway en RC7; canónico deshabilitado por defecto), cierre de auditoría con cobertura completa. Detalle en `docs/claude-native-factory/18-mision-iv.md`, `19-mision-v.md` y `20-mision-vi.md`. Matriz completa y niveles de evidencia en el README principal del repositorio (`README.md`); detalle técnico en `docs/claude-native-factory/14-*.md` y `15-*.md`.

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

## Activación por proyecto (RC7; perfil efectivo y Auditor por activación en RC8)

`/factory:activate` registra la activación persistente del proyecto (raíz canónica de Git, perfiles, reversible con `/factory:deactivate`); el hook `SessionStart` la recupera automáticamente y es silencioso/fail-open si el proyecto no está activo. `/factory:setup` prepara la configuración guiada pero nunca aplica cambios de proveedores/modelos: eso es solo la CLI humana `models.py` en la terminal del usuario. El instalador recomendado es `scripts/install-factory.sh` desde la raíz del repo (ver el README principal).
