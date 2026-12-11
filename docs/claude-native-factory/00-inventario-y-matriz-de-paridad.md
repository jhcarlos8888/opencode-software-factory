# Fase 0 — Inventario de funcionalidades y matriz de paridad

Fecha: 2026-12-11. Rama: `feature/claude-native-factory` (base `fcfbd89`, plugin piloto `bd68dc8`).

Método: auditoría de solo lectura del árbol real (backend `control-center/src`, definiciones `.opencode/`, `scripts/`, `docs/`, `native/`) contrastada con la documentación oficial de Claude Code 2.1.345 (versión instalada). Nada de lo aquí registrado se da por certificado por herencia de ramas anteriores.

## 0. Verificaciones ejecutadas realmente

| Comando | Resultado |
|---|---|
| `git status` / `git log --oneline -10` | Árbol limpio; rama `feature/claude-native-factory`; HEAD `bd68dc8` |
| `git show bd68dc8 --stat` | 17 archivos: plugin piloto + builder + planner + test |
| `claude plugin validate native/plugin --strict` | PASS (3 skills en fuente; aviso `ICON_MISSING` y de install-line, no bloqueantes) |
| `claude plugin validate native/dist/factory --strict` | PASS (16 skills empaquetadas: 3 wrappers + 13 originales como `reference/`; mismos avisos) |
| `python3 native/test_pilot.py` | No re-ejecutado en esta sesión; registrada su ejecución PASS previa según `native/README.md` (3 grupos) |

Aclaración sobre "3 vs 16 skills": no es discrepancia. `native/plugin/` solo contiene los 3 wrappers nativos; el builder empaqueta además las 13 skills originales bajo `reference/` en `native/dist/factory`. Ambas validaciones pasan.

## 1. Hallazgos estructurales

1. **El backend ya es agnóstico del transporte.** Solo `control-center/src/api/server.ts` y `security-audit-api.ts` importan Fastify; `src/web/` es presentación pura. El resto (~35 módulos: `execution.ts`, `task-planner.ts`, `adaptive-harness.ts`, `orchestration.ts`, `auditor-policy.ts`, `security-audit-orchestrator.ts`, `database.ts`, …) son funciones puras invocables directamente. El orquestador de auditoría recibe `SecurityAuditAgentInvoker` inyectado por diseño. La Fase 2 no es un desacople: es construir una fachada.
2. **El modelo de seguridad actual es localhost + chequeo de Origin**, con admisión explícita en el propio código de que no es autenticación contra procesos del mismo usuario (`server.ts:174`). La superficie HTTP desaparece con el plugin nativo (stdio), pero la autoridad debe residir en policies deterministas + `permissions.deny`/hooks, no en el transporte.
3. **Advertencia crítica del piloto actual**: los agentes nativos declaran `tools: mcp__plugin_factory_filesystem__*`, pero eso **no** restringe el hilo principal ni equivale a la protección del Auditor. `plugin validate --strict` no valida hooks ni comportamiento. El aislamiento read-only real requiere `permissions.deny` + hooks `PreToolUse` con `permissionDecision: "deny"` (o salida 2) y `onFailure: "block"` — aún no implementado (Fase 3).
4. **No certificado por herencia** (documentado en las propias fuentes):
   - Harness adaptativo: candidato con observaciones; E2E con proveedores reales pendiente (`docs/adaptive-agent-harness/08`, `11`).
   - Auditoría de seguridad Standard: siempre `incomplete`; cobertura total no certificada (`docs/security-operations/CERTIFICATION-*.md`).
   - Handoff bidireccional Claude↔OpenCode: no acreditado (`docs/multi-engine/02`).
   - Namespace/permisos del plugin nativo en sesión real: solo validado estructuralmente.
5. **Contratos oficiales verificados para 2.1.345**: eventos de hook (35, incluidos `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `PermissionRequest`), `permissionDecision: allow|deny|ask` con precedencia `deny > defer > ask > allow`, `hooks/hooks.json` en plugins sin prefijo, matchers por nombre de herramienta (incl. `mcp__plugin_*`), mercado local vía `.claude-plugin/marketplace.json`, `commands/*.md` → `/plugin:comando`, skills con carga bajo demanda (solo nombre+descripción al inicio), MCP de plugin con `mcp__plugin_<plugin>_<server>__<tool>` (el prefijo de servidor desnudo **no** casa en matchers).
6. **Los comandos son formato heredado** según la documentación oficial: para trabajo nuevo se prefieren skills; los comandos nativos `/factory:*` se mantienen viables como azúcar de invocación explícita.

## 2. Matriz de paridad

Columnas: origen → responsabilidad → equivalente nativo Claude Code (2.1.345) → código propio a conservar → adaptación necesaria → garantías de seguridad → pruebas de aceptación → estado.

Leyenda de estado: **OK** = operativo en nativo; **PILOTO** = presente pero consultivo/sin certificar; **PEND.** = no iniciado (fase indicada).

### A. Orquestación y ejecución

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| Motor de ejecución multi-agente (`control-center/src/api/execution.ts:2346` `startExecution`, cancel, decisiones, `execution.ts:2639` recuperación) | Ninguno directo: Claude Code coordina por conversación + subagentes nativos. Se conserva el motor Core para flujos especializados (p. ej. auditoría integral) | Todo `execution.ts` (sin Fastify) | Fachada de servicios (Fase 2) invocable por MCP/CLI; un único coordinador efectivo por ejecución (Fase 4) | Gate de admisión anti-doble-start; permisos por agente aislados por run; redacción; fail-closed | `execution-waves.test.ts`, `security-audit-execution-integration.test.ts` + nuevas de fachada MCP con BD aislada | PEND. (F2/F4) |
| Planificador adaptativo (`task-planner.ts:43` `planTask`, `adaptive-harness.ts:73/161` roster/olas) | Claude Code planifica tareas simples; el planificador determinista aporta roster/olas sugeridas sin LLM | Funciones puras, reutilizadas 1:1 | Ya expuesto por MCP `planner` (`native/runtime/planner.mts`); falta registro de decisiones persistido | Determinista; sin llamada a modelo; `authorizesExecution:false` fijo | `task-planner.test.ts`, `adaptive-harness.test.ts` (20/20) + `test_pilot.py` | **OK (consultivo, por diseño)** |
| Continuidad y handoffs (`orchestration.ts:348` prepareHandoff, `work-continuity.ts:17`) | Compactación nativa cubre la ventana de contexto; no persiste handoffs/evidencias | Composición de handoffs y continuidad (puras) | Mover `buildContinuityContext` (única pieza web, `server.ts:651`) a la fachada; persistir fuera de contexto (Fase 8) | Contenido de handoff = dato no confiable, sin elevación | `orchestration.test.ts`, `work-continuity.test.ts` | PEND. (F2/F8) |
| Ondas y catálogo de herramientas autorizadas (`execution-waves.ts`, `execution.ts:150-153`) | No existe; las herramientas nativas se gobiernan por permisos/hooks | Catálogos readTools/writeTools/shellTools/delegationTools | Exponer como consulta MCP + base de los hooks del Auditor | Lista cerrada, sin comodines | `execution-waves.test.ts` | PEND. (F2) |
| Recuperación de ejecuciones (`execution.ts:2639`, `database.ts:1090/1148/1138`) | `--resume`/continuar nativo cubre conversación, no ejecuciones Core | Funciones de recuperación e interrupción de huérfanas | Invocarlas al arrancar la fachada / comando `/factory:resume` | Marca interrupciones, no inventa resultados | Pruebas existentes de database/execution + E2E simulada | PEND. (F2/F8) |

### B. Auditor determinista (policies)

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| Política de herramientas y permisos (`auditor-policy.ts:385` `assessAuditorTool`, `assessOpenCodePermission`, `sandbox_not_implemented`) | `PreToolUse` con `permissionDecision: allow\|deny\|ask` + `permissions.deny/ask` en settings | Todo el clasificador determinista (sin LLM) | Runner de hook que llama a las policies; `onFailure: "block"`; sin inferir autorización del prompt | Fail-closed; casos no reconocidos → conservador; sin LLM como autoridad | `auditor-policy.test.ts` + **nuevas pruebas negativas** de bloqueo efectivo en sesión real | **EN CURSO** — matcher universal + `assessAuditorTool` + `ask` estructural certificados en sesión real (Sondas 5, 6, 8); faltan perfiles por ejecución y sandbox |
| Alcance de capacidades (`auditor-capabilities.ts:48`) | Ninguno fino; permisos nativos son por herramienta, no por recurso declarado | Validación comando↔recursos declarados | Enchufar al runner `PreToolUse` (payload Bash/Edit) | Comandos de inspección/test solo contra recursos declarados | `auditor-capabilities.test.ts` + negativas | **EN CURSO** — integrado al runner del hook |
| Política Git (`git-workflow-policy.ts:12`) | `permissions.deny` cubre parte; no distingue inspección remota segura | `gitRoundAuthorization`, `safeGitRemoteInspection` | Denegar commit/push por defecto vía settings + policy en hook | Commit/push denegados por defecto | `git-workflow-policy.test.ts` + negativa de push en sesión | **EN CURSO** — integrado al runner del hook |
| Política de diagnóstico (`diagnostic-policy.ts`) | Ninguno | Catálogo determinista de diagnósticos | Integrar al runner | Casos no reconocidos fallan conservadoramente | `diagnostic-policy.test.ts` | **EN CURSO** — integrado al runner del hook |
| Operaciones/recibos/tests del auditor (`auditor-operations.ts`, `auditor-project-tests.ts`, `auditor-test-recipes.ts`, catálogos) | Ninguno | Inspección de recibos shell, descubrimiento de tests, recetas obligatorias | Consumir desde el runner y desde la fachada | Recibos auténticos; listas obligatorias de tests | `auditor-operations.test.ts`, `auditor-project-tests.test.ts` | **EN CURSO** — integrado al runner del hook |

### C. Permisos y aprobaciones

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| Registro de grants de inspección (`auditor-registry.ts:28`, tabla `auditor_inspection_grants`) | Ninguno persistente nativo | Grants por `persistentInspectionKey`, inventario histórico | Operaciones MCP convalidadas (nunca autorización por argumento del modelo) | Grants temporales por run+recurso exacto, jamás permanentes | `auditor-registry.test.ts` + negativa: argumento ≠ autorización | PEND. (F2) |
| Aprobaciones por ejecución, gate de admisión, espera humana (`permission-approvals.ts`, `execution-guards.ts`, `human-wait-deadline.ts`) | Prompts de permiso nativos cubren interacción, no la cola de decisiones de ejecución Core | Patrones de aprobación por run, expiración | Cola de decisiones vía fachada + surfacing en sesión | Claim/release atómico de decisiones; expiración | Pruebas existentes + negativa de doble-respuesta | PEND. (F2) |

### D. Auditoría de seguridad especializada

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| Orquestador de auditoría (`security-audit-orchestrator.ts:4563`, invoker inyectado) | Ninguno: una revisión del modelo principal no sustituye el flujo completo | Roster hunters/critics/verifiers, trazas, coverage ledger, reanudación F03 | Nuevo invoker Claude-nativo (subagentes del plugin) sin Control Center | Verificador ≠ descubridor; `autoReplay=false` | `security-audit-orchestrator.test.ts` (3768 líneas) y 5 suites asociadas | PEND. (F9) |
| Detección de intención (`security-audit-intent.ts:132`) | Ninguno determinista | Señales full_audit/remediation/guidance, set ambiguo | Consumir en el comando/skill de entrada | Ambigüedad → pedir, no asumir | `security-audit-intent.test.ts` | PEND. (F9) |
| Alcance y snapshot (`security-audit-scope.ts:190`, `security-audit-source.ts`) | Ninguno | ≤1000 archivos, snapshot, scope Git diff | Reutilizar tal cual desde fachada | Snapshot inmutable del alcance | `security-audit-scope/source.test.ts` | PEND. (F9) |
| Presupuestos y uso (`security-audit-budget.ts:28`, `security-audit-usage.ts`, tabla `security_audit_usage`) | Ninguno (los presupuestos nativos de sesión no cubren invocaciones Core) | Categorías y baseline fail-closed con reservas | Consulta/actualización vía fachada | Fail-closed con reservas (mínimos 6/7/9) | `security-audit-budget.test.ts` (814 líneas) | PEND. (F2/F9) |
| Sandbox (`security-audit-sandbox.ts`, Bubblewrap) | Ninguno nativo de procesos arbitrarios | Sonda bwrap, validación de autorización | Mantener; opcional tras certificar hooks | Sin autorización válida no corre | `security-audit-sandbox.test.ts`, `artifacts.test.ts` | PEND. (F9) |
| Artefactos y reportes (`security-audit-artifacts.ts`, `security-audit-reports.ts:162`) | Ninguno | Layout de run, marcador INCOMPLETO, paquete de 6 reportes | Rutas bajo `FACTORY_STATE_DIR`, jamás en el proyecto auditado | `assertSecurityAuditOutputOutsideTarget` | `artifacts/reports.test.ts` | PEND. (F9) |
| Consolidación (`security-audit-consolidation.ts:188`) | Ninguno | Clusters, identidad de candidatos, missing controls | Reutilizar tal cual | Determinista | `security-audit-consolidation.test.ts` | PEND. (F9) |
| Remediación y verificación focalizada (`security-audit-focused-*.ts`, tabla `security_audit_remediations`) | Ninguno | Ledger de intentos/recibos, revalidación, consenso 2 verificadores, hashes | Invocación por comando `/factory:security` + MCP | `verified_fixed` exige revalidación con evidencia | `security-audit-focused-*.test.ts`, `execution-links.test.ts` | PEND. (F9) |
| Unidades, fases, upstream, contratos de proveedor (`security-audit-unit-ids.ts`, `phase-status.ts`, `upstream.ts`, `contracts.ts`) | Ninguno | IDs de unidad, estado de fases, procedencia sembrada, errores 429/timeout normalizados | Reutilizar tal cual | Procedencia del descubridor verificada | Suites propias por módulo | PEND. (F9) |

### E. Infraestructura transversal

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| Redacción de secretos (`redaction.ts:9/28/33`) | Ninguno | `redactSecrets`/`sanitizeText`/`safeJson` | Aplicar en TODO lo que la fachada persista o devuelva | Deny de `.env*`/`.git`/`.ssh`/`.aws`; sin secretos versionados | `redaction.test.ts` | PEND. (F2, transversal) |
| Seguridad de requests HTTP (`request-security.ts`) | **Obsoleta en nativo**: la superficie HTTP desaparece (stdio) | Solo `inspectRequestSecurity` como capa de defensa si el Control Center sigue vivo | Ninguna para el plugin | — | `request-security.test.ts` | OK (legado) |
| Guardas de filesystem e instrucciones (`filesystem-guards.ts:24/86`, `instruction-files.ts`, `work-instruction-limit.ts`) | Permisos nativos por herramienta, no equivalentes | realpath canónico fail-closed, globs sensibles, límites de instrucción | Reutilizar en fachada y MCP | Fail-closed en raíz de proyecto | `filesystem-guards.test.ts`, `instruction-files.test.ts` | PEND. (F2) |
| Direct mode (`direct-mode.ts`) | Conversación directa nativa lo cubre mejor | Reanudación de sesión OpenCode y filtrado | Reutilizar para el adaptador OpenCode (Fase 5) | Un solo agente favorito | `direct-mode.test.ts` | PEND. (F5) |
| Persistencia SQLite (`database.ts`, `security-audit-persistence.ts`) | Ninguno (la memoria nativa de sesión no es evidencia) | Esquema completo + migraciones in-place | BD **aislada** para el desarrollo nativo (nunca la activa); dir 0700, sin symlinks | 0600/0700, reject symlinks, `PRAGMA quick_check` | `database.test.ts`, `security-audit-migration.test.ts` | PEND. (F2) |
| Modelos/proveedores (`models.ts`, `claude-mcp.ts`, `claude-skills.ts`) | `/model` + settings (`model`, `availableModels`, `modelPicker`); gateway vía `ANTHROPIC_BASE_URL`+token (verificado 2.1.345) | Asignaciones/favoritos/preferencias por proveedor en SQLite | Perfiles separados por env/proyecto; **no tocar `~/.claude/settings.json`**; sin credenciales versionadas | Asignaciones actuales intactas; selección manual | `models.test.ts`, `claude-mcp.test.ts`, `claude-skills.test.ts` | PEND. (F6) |
| Preflight de proyectos (`projects.ts:59` + consumo atómico `database.ts:496`) | Análisis ad-hoc nativo no persiste decisión de preflight | Quick/focused/deep + equipo recomendado + consumo atómico | Exponer por fachada/`/factory:plan` | Revalidación antes de consumir | `projects.test.ts` | PEND. (F2) |
| Activos de fábrica (`factory.ts:18/61`) | Ninguno | Lectura de `config/`+`templates/` y merge de asignaciones | Reutilizar tal cual | — | (cubierto indirectamente por verify-factory.sh) | OK (reutilizable) |
| Integración OpenCode (`opencode-*.ts`, 13 módulos) | Ninguno (el adaptador es propio) | Permiso, entorno, grants nativos con backup, retry, turn-result | Base del adaptador auxiliar (Fase 5): **no shell libre ni `--auto`** | `ensureNativeGrantBoundary` revoca permisos salvados | 11 archivos `opencode-*.test.ts` | PEND. (F5) |
| Telemetría de build (`runtime-build.ts`, `scripts/write-build-info.mjs`) | Ninguno | Huella de build y detección de desync | Mantener para diagnóstico `/factory:doctor` | Detecta binario desincronizado | `runtime-build.test.ts`, `build-info.test.mjs` | OK (reutilizable) |
| Scripts deterministas (`scripts/security-audit.mjs`, `verify-factory.sh`, `verify-opencode-agents.py`, `factory.py`) | Ninguno | Auditoría npm determinista; batería estructural; instalador reversible 55 ficheros | `factory.py` como referencia del instalador nativo (Fase 10); verify-factory sigue válido para el flujo clásico | Sin llamadas a modelos; procedencia SHA-256 | Suites propias registradas (654 pruebas PASS según CERTIFICATION-2026-11-28) | OK (legado) |

### F. Definiciones (agentes, skills, comandos, MCP)

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| 7 agentes (`.opencode/agents/*.md`, 60–694 líneas de contrato c/u) | `agents/*.md` con `name/description/tools/model`; delegación por descripción | Cuerpo instructivo completo (estados finales del reviewer, protocolo de tester, HANDOFF-ID, formato cloud-arbiter, 2 modos del build) | Traducir contratos; **no copiar YAML de permisos literal** → `tools` + `disallowedTools` + settings deny; `model: inherit` | Anti-suplantación; sin commit/push sin autorización; verificado/inferido/pendiente separados | Carga real en sesión + ejercicio de delegación | **OK** — contratos íntegros nativos, carga real certificada (Sonda 2) |
| 13 skills (`.opencode/skills/` + `.agents/skills/reverse-engineer-anything`) | `skills/<n>/SKILL.md`, carga bajo demanda, `disable-model-invocation` | Contenido íntegro con licencias y procedencia (inventario SHA-256 en dist) | 11 autónomas reutilizables; `continuous-workflow` y auditoría completa de `security-audit` dependen del orquestador (F9); `reverse-engineer-anything` requiere MCP `rea` aún no declarado | Wrappers consultivos; invocación explícita | Descubrimiento real + invocación en sesión | PILOTO (catálogo; ejecución nativa sin certificar) |
| 6 comandos (`.opencode/commands/`: planificar, implementar, revisar, verificar, calidad-java, auditoria-seguridad) | `commands/*.md` → `/factory:<nombre>` (formato heredado oficial; skills como alternativa) | Enrutado a agente + skills del flujo | Mapear a `/factory:plan`, `/factory:build`, `/factory:review`, `/factory:test`, `/factory:security`… (Fase 7) | Sin autorización automática | Invocación manual en sesión real | **EN CURSO** — /factory:plan,status (skills) y build,test,review,resume,reverse,security,doctor,config,usage con respaldo real; certify diferido a F9 |
| MCP filesystem (`.opencode/mcp/factory-filesystem.mjs`, 646 líneas) | `.mcp.json` de plugin, `mcp__plugin_factory_filesystem__*` | Código íntegro (Node puro, autónomo, sin UI) | Ya empaquetado sin cambios en el dist | Sin escritura/shell/red; `O_NOFOLLOW`; límites de tamaño; bloques sensibles | `factory-filesystem.test.mjs` + rechazos en `test_pilot.py` | **OK** (reutilizado tal cual) |
| MCP planner (`native/runtime/planner.mts`) | MCP de plugin | Reutiliza `planTask`/`adaptiveRosterFromPlan`/`deriveWavePlan` del backend real | Registro de decisiones persistido (F2); hoy `authorizesExecution:false` fijo | Sin herramienta `execute` (verificado por test) | `test_pilot.py` + validación oficial | PILOTO |

### G. Interfaz web

| Funcionalidad (origen) | Equivalente nativo | Conservar propio | Adaptación | Garantías | Pruebas | Estado |
|---|---|---|---|---|---|---|
| Control Center (React+Vite+Fastify, `control-center/`) | Conversación nativa + comandos + preguntas | Íntegro como mecanismo de recuperación y referencia | NINGUNA retirada antes de paridad certificada (Fase 12); el backend Core debe funcionar sin la UI (Fase 2) | No borrar prematuramente | `npm run verify` (pruebas + typecheck + security:audit + verify-factory.sh) | OK (legado, congelado como rollback) |

## 3. Riesgos y pendientes que condicionan el orden de trabajo

1. **Bloqueo de Fase 3**: sin hooks `PreToolUse` certificados con pruebas negativas, el plugin permanece consultivo — no se habilitan escritura, shell ni tester nativos.
2. **Autoridad de autorización**: ninguna operación MCP puede aceptar identidad/permiso desde argumentos del modelo (regla de Fase 2); los grants del registro son la única fuente.
3. **Doble orquestación**: el motor Core solo corre flujos especializados completos; en tareas normales el coordinador es Claude Code (Fase 4).
4. **Presupuesto**: ninguna prueba E2E real contra proveedores sin autorización; las pruebas nativas usan fixtures, mocks y BD aislada.
5. **Compatibilidad**: hooks documentados y verificados contra 2.1.345; toda adopción nueva se re-verifica contra la versión instalada antes de usarla.

## 4. Siguiente acción concreta

**Fase 1**: completar el plugin nativo conservando el modo consultivo —
1. Traducir los cuerpos completos de los 7 agentes a `native/plugin/agents/*.md` (contratos, formatos de informe, garantías; permisos traducidos, no copiados).
2. Añadir `commands/` con `/factory:plan`, `/factory:review`, `/factory:status` (los que hoy solo requieren lectura) — escritura/test/permanecen diferidos.
3. Re-construir con `native/build.py` y re-validar con `claude plugin validate --strict` + `native/test_pilot.py`; registrar evidencia aquí.
