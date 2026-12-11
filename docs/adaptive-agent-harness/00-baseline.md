# 00 · Línea base — Adaptive Agent Harness

Fecha: 2026-12-11 · Rama: `feature/adaptive-agent-harness` · Worktree aislado:
`opencode-software-factory-adaptive` (hermano del repositorio de trabajo).

## Estado inicial verificado

- Commit base: `a78f5ad` (mismo commit de la auditoría anterior; confirmado con
  `git log --oneline -5`).
- Rama de trabajo original: `master`, sin modificaciones rastreadas.
- Elementos no rastreados en el directorio original (conservados intactos, no
  eliminados ni copiados): `.playwright-mcp/`, `cert-2026-11-27-form-antes-de-iniciar.png`,
  `flow-2026-11-27-instruccion.png`.
- Instalación activa (`~/.local/share/opencode-software-factory`): NO modificada
  en ninguna fase de este trabajo. Todo el desarrollo ocurre en el worktree.
- No se modificó: configuración global de Claude Code/OpenCode, credenciales,
  modelos, proveedores, favoritos ni `opencode.json` del repositorio.

## Verificación de línea base (evidencia real)

Comando: `cd control-center && npm ci && npm run verify` en el worktree aislado.

Resultado: **exit 0**, ejecutado completo el 2026-12-11. Incluye:

1. `npm run test:orchestration` — suites `tsx --test src/api/*.test.ts` +
   `node --test` de scripts (factory-filesystem, build-info, security-audit).
2. `npm run typecheck` — `tsc --noEmit` para API y web.
3. `npm run security:audit` — auditoría de seguridad estática del panel.
4. `python3 -m py_compile` de `factory.py`, `verify-opencode-agents.py` y su test.
5. `bash scripts/verify-factory.sh` — batería estructural completa:
   - 25 pruebas Python de contratos de permisos/agentes/MCP filesystem: OK
     (`Ran 25 tests ... OK`).
   - frontmatter YAML válido en 13 skills: PASS.
   - procedencia `security-audit` con `sha256sum -c` y sus dos suites oficiales: PASS.
   - registro real de los 7 agentes con OpenCode 2.1.4 (modos, proveedores y
     modelos correctos por rol): PASS.
   - self-test del instalador (`SELF-TEST COMPLETADO`): PASS.
6. `git diff --check`: limpio.

Salida completa conservada en el registro de la sesión (exit 0 verificado).

## Capacidades de línea base inventariadas

| Capacidad | Mecanismo verificado |
| --- | --- |
| Flujo tradicional | `execution.ts` · olas fijas `EXECUTION_WAVES` (6 olas) |
| Flujo Quick / profundidades | `task-planner.ts` · `planTask(depth)` quick/focused/deep |
| Modo directo | `direct-mode.ts` + rama `directMode` en `makeAgentPrompt`; solo lectura |
| Auditoría de seguridad | `security-audit-orchestrator.ts` (6 fases) + presupuesto + ledger |
| Remediación de seguridad | `securityRemediation` en `StartExecutionOptions` |
| Continuidad de rondas | `work-continuity.ts` + `buildContinuityContext` + sesiones nativas |
| Orquestación multi-motor | `execution.ts` (OpenCode serve local + Claude Agent SDK) |
| Selección manual de agentes | Asignaciones del equipo + `selectAgentsForTask` |
| Permisos y aprobaciones | `permission-approvals.ts`, `createClaudeDecision`, decisiones SQLite |
| Auditor automático | `auditor-policy.ts` + catálogos + registro (fail-closed) |
| Gestión de sesiones | `database.ts` (SQLite) · snapshot por ejecución |
| Cancelación/recuperación | `cancelExecution`, `markUnfinishedExecutionsInterrupted` |
| Handoffs con integridad | `orchestration.ts` · SHA-256, procedencia, truncado, `idAuthor` |
| Recibos shell | `getExecutionShellToolEvents` + `formatShellExecutionAuditContext` |
| Persistencia SQLite | `database.ts` + `getFactoryDatabase()` |
| MCP | `claude-mcp.ts` (factory_filesystem) + `opencode.json` (3 MCP) |
| Skills | 12 locales + 1 de terceros; plugin `factory-skills` para Claude |
| Telemetría de uso | Eventos `USAGE` por agente (OpenCode session_v2 / Claude SDK result) |

## Hallazgos de diagnóstico (contraste con "Unhobbling agent harnesses")

Artículo de referencia: Lance Martin, 2026-12-08, leído completo. Se evaluó
contra Claude Opus 4.5→5.5 / Fable; **nuestra fábrica es multimodelo**
(Kimi K3.1 Pro, GLM-5.3-Flash, DeepSeek V4.1 Flash y Claude según favoritos),
por lo que ninguna recomendación se aplica por analogía directa: cada cambio se
activa tras feature flag deshabilitado por defecto y se documenta su
certificación pendiente.

### H1 · Duplicación de instrucciones de rol (confirmado en ambas rutas)

`loadRoleInstructions` lee el cuerpo de `.opencode/agents/<id>.md` y lo inyecta
como bloque `INSTRUCCIONES DE TU ROL:` dentro del prompt de usuario
(`makeAgentPrompt`, execution.ts:1259-1260). Después:

- **Ruta Claude**: `runClaudeAgent` recibe ese mismo texto y lo añade OTRA VEZ
  en `systemPrompt.append` (execution.ts:1373). Doble inclusión literal.
- **Ruta OpenCode**: la sesión se crea con `agent: agent.agentId`
  (execution.ts:831), así que OpenCode ya carga el mismo `.md` como system
  prompt nativo del agente. Doble inclusión efectiva.

Fuente única propuesta: el `.md` del agente como system prompt autoritativo
(nativo en OpenCode; `systemPrompt.append` en Claude), eliminando la copia del
prompt de usuario.

### H2 · Bloque operativo universal sobredimensionado

`makeAgentPrompt` inyecta a TODOS los roles un bloque fijo (~8 párrafos:
VERIFICACIÓN Gradle/JUnit, DIAGNÓSTICOS SEGUROS, INVENTARIO Y LIMPIEZA,
DIAGNÓSTICOS NPM, CAPACIDADES DEL AUDITOR, PERMISOS Y CONTINUIDAD) más
`roleOverrides` y catálogos. Parte es política de seguridad obligatoria
(conservar); parte es procedimiento operativo irrelevante para roles de solo
lectura (p. ej. instrucciones Gradle a `architect`/`reverse`). El artículo
recomienda indicar **cuándo aplica** cada regla; la corrección separa política
universal de procedimiento por rol.

### H3 · Amplificación de contexto por handoffs íntegros

Cada agente recibe `previousResults` con el contenido COMPLETO de cada handoff
previo (límite individual 48 000 caracteres, `MAX_HANDOFF_OUTPUT_CHARS`,
orchestration.ts:335). Con 6-7 agentes, oleadas sucesivas re-inyectan informes
completos: el agente de la ola N recibe N-1 informes íntegros; en una
ejecución de 6 agentes se transfieren hasta ~15 copias de informe en prompts
(la cifra exacta depende de motores y fases). Propondremos transferencia
selectiva determinista (sin LLM adicional), conservando los íntegros en SQLite
y en el resumen de ejecución.

### H4 · Planificador sobre-prescriptivo

`planTask` recomienda 5 agentes (`architect, implementer, reviewer, tester,
cloud-arbiter`) para casi cualquier implementación y 6 (`+ build`) para
implementaciones amplias; la ejecución tradicional recorre 6 olas fijas
aunque la tarea sea pequeña. Los 7 especialistas se conservan; la propuesta
añade un roster adaptativo determinista por niveles (1-4) tras feature flag,
respetando la selección manual y la petición explícita de equipo completo.

### H5 · Verificaciones redundantes entre roles

Implementer, Tester y Reviewer pueden ejecutar las mismas verificaciones. Ya
existen activos deterministas reutilizables: los recibos shell persistidos
(`formatShellExecutionAuditContext`, fuente de verdad SQLite) que ya reciben
Reviewer y Árbitro, y la instrucción "Reutiliza resultados comprobados de
otros agentes". La optimización refuerza el contrato (evidencia vigente,
repetición solo si cambió el código) en lugar de crear un subsistema nuevo.

### H6 · Telemetría de recursos existente

Los eventos `USAGE` por agente ya capturan tokens (OpenCode session_v2;
Claude SDK result con cache read/write). Falta un agregado por ejecución; se
añadirá de forma aditiva (evento de cierre), sin inventar valores cuando el
proveedor no informa (campos `null` explícitos).

## Restricciones verificadas (no negociables, intactas)

Auditor fail-closed, perfiles read-only con deny por motor, hooks PreToolUse
de aislamiento, `settingSources: []` de Claude, `strictMcpConfig`, límite de
48 000 caracteres con marcador de truncado, `idAuthor`, SHA-256, ledger de
decisiones, aprobaciones humanas, cancelación y recuperación. Ninguna
optimización tocará modelos, proveedores, favoritos ni permisos ampliados.

## Procedimientos de recuperación y reversión existentes

- `factory.py uninstall` (conserva archivos modificados), `status`, `doctor`.
- `npm run deploy` / `verify` del panel; unidad systemd del usuario.
- Backups de ramas existentes (`backup/*`).
- Este trabajo añade además: rama `feature/adaptive-agent-harness` + worktree;
  rollback = `git worktree remove` + borrar rama, o `git checkout master`.
  El modo tradicional permanece como comportamiento por defecto.
