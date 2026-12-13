# Software Factory — Claude Native Edition

Sistema local de ingeniería de software multiagente y multiproveedor que amplía Claude Code con planificación adaptativa, especialistas, herramientas MCP, permisos, persistencia, enrutamiento de modelos y verificación basada en evidencia.

**Estado:** experimental **0.1.0-rc.6** (Misión X, 2026-12-13), **no certificado integralmente**: la certificación por componentes deja B (contingencia multiproveedor) y C (auditoría/remediación) bloqueados —ver la matriz— y ASE permanece bloqueado hasta certificar el núcleo. La edición nativa funciona como plugin de Claude Code; el Control Center web y la instalación clásica de OpenCode se conservan como modalidades separadas y alternativa de continuidad ([README-legacy.md](README-legacy.md)).

| Identidad | Valor |
| --- | --- |
| Producto | Software Factory |
| Edición | Claude Native Edition |
| Plugin | `factory` |
| Marketplace local | `factory-local` |
| Instalación | `factory@factory-local` |
| Comandos | `/factory:*` |
| Enrutador adaptativo | FAMR |
| Repositorio | `jhcarlos8888/opencode-software-factory` |

## Contenido

- [Qué puede hacer](#qué-puede-hacer)
- [Arquitectura](#arquitectura)
- [Inicio rápido](#inicio-rápido)
- [Instalación reversible](#instalación-reversible)
- [Comandos de Claude Code](#comandos-de-claude-code)
- [Especialistas](#especialistas)
- [Skills y MCP](#skills-y-mcp)
- [Flujo de trabajo](#flujo-de-trabajo)
- [Ejemplo completo de desarrollo](#ejemplo-completo-de-desarrollo)
- [Modelos, proveedores y credenciales](#modelos-proveedores-y-credenciales)
- [Administración desde terminal](#administración-desde-terminal)
- [Diagnóstico](#diagnóstico)
- [Seguridad y certificación](#seguridad-y-certificación)
- [Validación y desarrollo](#validación-y-desarrollo)
- [Modalidades anteriores](#modalidades-anteriores)
- [Documentación técnica](#documentación-técnica)

## Qué puede hacer

La sesión principal de Claude Code conserva la coordinación. El plugin añade capacidades de ingeniería, no una segunda interfaz ni un coordinador redundante.

Revisión del 13 de diciembre de 2026, tras la Misión IX (suite nativa **64/64**, aprovisionamiento **8/8**, validación estricta del plugin ×2, `npm run verify` PASS). Cada capacidad distingue su nivel de evidencia; las correcciones posteriores deben actualizar esta matriz:

| Capacidad | Estado verificado |
| --- | --- |
| Planificación adaptativa y selección de especialistas | Verificada (contrato). Modos Quick/Adaptive/Deep; la precedencia crítica (equipo completo/auditoría integral) anula Quick (Misión V §1) |
| Siete subagentes consultivos | Carga comprobada en Claude Code; heredan el modelo de la sesión |
| Nueve servidores MCP (6 internos + Context7 + Playwright offline + REA-lite) | Integración comprobada con cliente Claude real y proveedor sintético; Context7 despachado por subagentes en real; Playwright jamás descarga (paquete fijado resuelto localmente); REA-lite propio con inspección fail-closed (Misión VI §5) |
| Tareas, rondas, handoffs, historial y recuperación | Pruebas locales y de contrato |
| Auditor de permisos y recibos (hooks) | Verificado por contrato; no equivale por sí solo a una sandbox |
| Delegación OpenCode auxiliar | Contrato aprobado; aceptación productiva pendiente |
| Delegación Claude por FAMR (gateway) | **Implementada y verificada en vivo** con OpenRouter gratuito (precio 0 reverificado, identidad y consumo reconciliados); deshabilitada por defecto. Groq deshabilitado (TPM free + auxiliares del CLI no reconciliables); NVIDIA no habilitado por términos (solo evaluación) |
| Gateway multiproveedor | Identidad auténtica pre-entrega (ambos protocolos), consumo desconocido ⇒ error (jamás 0/0), presupuesto vinculante por credencial con reserva atómica, sandbox bwrap obligatorio: verificado por contrato y en el caso real anterior |
| Auditoría Claude real | Ruta implementada con gates (identidad/uso/sandbox, ciclo de vida cerrado). Misión VI: el adaptador entrega SOLO el `result` terminal auténtico del SDK (antes concatenaba narraciones intermedias y el parser descartaba JSON válidos —causa raíz reproducida sintéticamente—). En intentos reales acotados llegó a producir hallazgos y cobertura parcial, pero quedó `incomplete` (presupuesto de validación agotado en Quick; cooldown por rate-limit del proveedor free en standard; consumo desconocido en un turno). **No certificada**: sin cobertura completa ni consumo íntegramente conocido no hay remediación ni certificación; remediación Claude sigue bloqueada fuera de contrato |
| Contingencia (fallback) | Verificada por contrato sintético con conteo de hits: 401/403/404/429 ⇒ una contingencia; 5xx/timeout/stream parcial ⇒ sin reintento. Sin failover entre dos proveedores reales elegibles (hoy solo hay uno) |
| Benchmark | Batería ligera real 3/3 en OpenRouter y benchmark justo mismo-cliente (Misión IV): directo 6/8 con la mitad de invocaciones que adaptativo en tareas pequeñas. Multiproveedor y de escritura pendientes |
| Instalación marketplace | E2E verificada en perfil aislado (Misión IV §6: init/doctor/gateway/config/recover/start/update/rollback); validación estricta PASS sobre artefacto y marketplace |
| ASE y sustitución definitiva de la UI | Bloqueadas hasta certificar el núcleo |

Las pruebas de contrato no demuestran acceso a proveedores reales. Una respuesta real de un modelo tampoco certifica el flujo completo de ingeniería.

## Arquitectura

```mermaid
flowchart TD
  C[Claude Code: coordinador] --> P[Plugin factory]
  P --> F[Filesystem y planner]
  P --> L[Ledger y hooks de auditor]
  P --> D[Delegate y audit]
  D --> R[FAMR: política y presupuesto]
  R --> G[Gateway local para Claude]
  R --> O[OpenCode auxiliar autorizado]
  G --> V[Proveedores compatibles autorizados]
  O --> W[Modelos autorizados por OpenCode]
  L --> S[(SQLite aislada)]
```

- El planner recomienda el roster y las oleadas; no autoriza ejecución.
- Los subagentes nativos son consultivos. Las asignaciones persistidas se aplican a las rutas de delegación explícitas, no cambian el modelo heredado por los subagentes nativos.
- FAMR evalúa proveedor, modelo, capacidades, coste, cuota, privacidad, presupuesto y política; el gateway aplica además política vinculante por credencial (modelos permitidos, techo de tokens, clasificación de datos) con reserva atómica.
- Los especialistas read-only no deben escribir ni ejecutar shell. La sesión coordinadora puede proponer operaciones y solicitar los permisos correspondientes; una escritura la aplica la sesión principal con autorización, nunca un especialista consultivo.
- El estado nativo es independiente del Control Center. No se usa la base de datos activa del panel como estado de prueba.

## Inicio rápido

### Requisitos

Linux para las pruebas de aislamiento bwrap; Git, Python 3, Node.js >= 24, npm y Claude Code instalado con una conexión de modelo autorizada. OpenCode es necesario para las funciones que lo utilizan como auxiliar. Las herramientas Java/Python/Node del proyecto se instalan por separado según su stack.

Comprobar versiones:

```bash
git --version
python3 --version
node --version
npm --version
claude --version
```

### Construir el plugin local

```bash
git clone https://github.com/jhcarlos8888/opencode-software-factory.git
cd opencode-software-factory
FACTORY_REPO="$(pwd -P)"
(cd control-center && npm ci)
python3 native/build.py
python3 native/test_pilot.py
claude plugin validate native/dist/factory --strict
claude plugin validate native/dist --strict
```

Si ya tienes el repositorio, usa su ruta existente y no lo clones otra vez. El builder rechaza sobrescribir un artefacto existente: conserva el anterior fuera del árbol generado antes de reconstruir. No borres respaldos ni datos persistidos.

### Probar en una sesión temporal, sin instalar el plugin

Desde la misma terminal, con FACTORY_REPO definido:

```bash
DEMO="$(mktemp -d)"
printf 'Proyecto sintético de evaluación\n' > "$DEMO/README.md"
cd "$DEMO"
claude --plugin-dir "$FACTORY_REPO/native/dist/factory"
```

Dentro de Claude Code escribe:

```text
/factory:doctor
/factory:status
/factory:plan Analiza este proyecto de ejemplo y propone verificaciones
```

La sesión necesita un modelo conectado y puede consumir cuota de ese modelo. Usa una conexión autorizada con presupuesto conocido. No activa por sí sola delegaciones externas ni configura proveedores — para eso está el canal humano de la CLI y el launcher del gateway (abajo), no decenas de variables sueltas en tu shell. Nunca compartas proyectos privados con modelos gratuitos que no permitan ese uso.

### Gateway FAMR en un comando (operador)

Si ya aprovisionaste secretos (`~/.config/software-factory/secrets/providers.env`, ver [Modelos, proveedores y credenciales](#modelos-proveedores-y-credenciales)) y el estado FAMR está inicializado:

```bash
FACTORY_GATEWAY_TOKEN='<token-que-tu-generas>' scripts/run-factory-gateway.sh
# imprime {"port":N,...} en stdout; comprueba: curl http://127.0.0.1:N/healthz
```

El launcher aplica valores por defecto seguros (solo OpenRouter, registro obligatorio, estado canónico en `~/.local/state/factory-gateway`) y rechaza secretos sin permisos 600. Sin credencial de ejecución válida por request, el gateway falla cerrado aunque conozcas el token global.

La carga de secretos es **estricta y por datos**: el launcher jamás usa `source` ni evalúa shell; valida propiedad/modo/sin-symlinks, lista cerrada de variables y charset de valores, e inyecta solo los proveedores habilitados (`FACTORY_PROVIDER_KEY_APMIX` se conserva deshabilitada y nunca se inyecta). `FACTORY_GATEWAY_DRY_RUN=1` lista solo nombres. La vía operativa recomendada es el lanzador de la fábrica:

```bash
scripts/factory-claude.sh init            # estado + token local 0600 (nunca impreso)
scripts/factory-claude.sh gateway start   # o stop | status
scripts/factory-claude.sh start           # Claude Code con este plugin (nunca unsandboxed por herencia)
scripts/factory-claude.sh doctor          # diagnóstico sin inferencia
```

## Instalación reversible

El builder genera `native/dist/factory` y `native/dist/.claude-plugin/marketplace.json`. Actualmente no se distribuye como paquete publicado en el marketplace oficial. La instalación persistente local requiere autorización del operador y su ciclo completo (instalar → usar → actualizar → desinstalar) aún debe certificarse en un perfil aislado.

Cuando esa instalación esté autorizada, desde una terminal:

```bash
claude plugin marketplace add "$FACTORY_REPO/native/dist"
claude plugin install factory@factory-local
claude plugin list
```

Reinicia Claude Code y ejecuta `/factory:doctor` y `/factory:status`. No cargues simultáneamente una copia instalada y otra por --plugin-dir.

Para actualizar después de reconstruir y validar el artefacto, consulta la ayuda de la versión instalada y usa `claude plugin marketplace update factory-local` y `claude plugin update factory@factory-local`. Verifica la versión efectiva y reinicia. El ciclo de actualización local sigue pendiente de aceptación completa.

Para retirar la instalación de usuario y conservar datos:

```bash
claude plugin uninstall factory@factory-local --keep-data
claude plugin marketplace remove factory-local
```

La desinstalación no borra el estado histórico, el estado FAMR canónico ni el servicio original. Si instalaste con otro scope, usa el mismo scope al retirar. La sesión temporal con --plugin-dir no requiere desinstalación.

**Verificado 2026-12-12 en un HOME temporal**: el ciclo completo `marketplace add` → `install` → `list` (habilitado) → `update` → `uninstall --keep-data` → `marketplace remove` funcionó, y `claude plugin details` reporta 35 skills, 7 agentes, 2 hooks y 6 MCP. La instalación persistente en tu HOME real no se ejecutó automáticamente: es tu decisión (ver [Misión III](docs/claude-native-factory/16-mision-iii.md)).

## Comandos de Claude Code

Inventario completo verificado: **19 comandos** en `native/plugin/commands/` y **3 skills invocables** (`plan`, `status`, `workflow`). Escribe los comandos dentro de Claude Code, no en Bash.

| Comando | Función efectiva |
| --- | --- |
| `/factory:doctor` | Diagnosticar planner, ledger, delegador, router y bloqueos |
| `/factory:status` | Consultar capacidades del piloto (skill) |
| `/factory:plan <tarea>` | Proponer especialistas, oleadas y criterios (skill) |
| `/factory:workflow` | Orientar el flujo consultivo adaptativo (skill) |
| `/factory:build <tarea>` | Propuesta de coordinación técnica; no ejecuta toda la orquestación |
| `/factory:reverse <alcance>` | Reconstrucción estática de flujos y dependencias |
| `/factory:review <cambio>` | Revisión independiente de solo lectura |
| `/factory:test <módulo>` | Plan de pruebas; el Tester consultivo no ejecuta shell (las pruebas las corre la sesión principal con tu autorización) |
| `/factory:security <solicitud>` | Clasificar orientación, remediación o auditoría; respetar modalidad y gates |
| `/factory:certify <runId>` | Evaluar una auditoría persistida mediante el certificador determinista |
| `/factory:resume` | Recuperar tareas y rondas; puede marcar ejecuciones interrumpidas |
| `/factory:usage [threadId]` | Consultar uso observado e integridad del ledger |
| `/factory:config` | Consultar perfil activo de conexión/motor auxiliar y cómo cambiarlo |
| `/factory:models` | Consultar asignaciones y favoritos; no aplica cambios (canal humano: `models.py`) |
| `/factory:favorites` | Consultar/preparar favoritos |
| `/factory:assign <especialista y modelo>` | Preparar propuesta de asignación; aplicación humana por CLI |
| `/factory:profile` | Preparar perfil de rendimiento; no modifica asignaciones |
| `/factory:providers [proveedor]` | Consultar registro, catálogo y preparar autorización |
| `/factory:quota [proveedor]` | Consultar cuota conocida/desconocida, consumo y cooldowns |
| `/factory:router <agente> [harness]` | Explicar/seleccionar ruta FAMR sin inferencia del especialista |
| `/factory:gateway` | Consultar contrato y arranque del gateway; no lo inicia por ti |
| `/factory:benchmark [modelo]` | Presentar plan de benchmark; la ejecución real exige autorización y proveedor elegible (batería ligera 2026-12-12 en la matriz) |

Los comandos conversacionales consumen la cuota normal de la sesión Claude si el modelo responde. Que un comando no inicie inferencia adicional de especialistas no significa que la sesión sea gratuita. Las operaciones de persistencia, shell o escritura pueden requerir aprobación. No usar resume/recover_state mientras haya rondas activas legítimas sin revisar su estado.

## Especialistas

| ID | Responsabilidad |
| --- | --- |
| architect | Arquitectura, módulos y contexto |
| build | Coordinación consultiva y equipo propuesto |
| implementer | Propuesta de código y cambios (consultivo: no aplica) |
| reviewer | Revisión independiente, regresiones y seguridad |
| tester | Plan de verificación, criterios y evidencia (consultivo) |
| reverse | Ingeniería inversa estática |
| cloud-arbiter | Consolidación y discrepancias |

Sus definiciones nativas están en `native/plugin/agents/`. Heredan el modelo de la sesión y utilizan MCP de lectura (build también planner). No inventan resultados de shell ni modificaciones. El delegador permite una ruta separada de especialistas con asignación persistida y gates del operador. No es obligatorio usar todo el roster por tarea.

Asignaciones productivas canónicas preservadas (desde el Control Center original, aplicadas por el canal humano `models.py` con doble hash): architect/reviewer/cloud-arbiter → claude `glm-5.3`; build/implementer/reverse/tester → opencode `opencode-go/deepseek-v4.1-flash` (todos workspace-write/automatic). El perfil `economic` (OpenRouter Ember gratuito para los especialistas compatibles; implementer excluido por ser rol de escritura) es **solo de evaluación, no productivo**: aplicarlo exige el comando humano de perfil. Hallazgo: la delegación Claude real es de solo lectura por diseño; un implementer Claude con grant de escritura es bloqueado por la ruta.

## Skills y MCP

El paquete contiene 16 skills: `plan`, `status` y `workflow` invocables, más 13 skills de referencia preservadas: `continuous-workflow`, `dependency-audit`, `implementation-plan`, `independent-review`, `java-build-quality`, `metric-collector`, `project-discovery`, `security-audit`, `security-scan`, `spring-boot-architecture`, `systematic-debugging`, `test-and-repair` y `reverse-engineer-anything`.

Se consultan como referencia; no conceden permisos adicionales ni garantizan que las herramientas externas (JDK, Maven, etc.) estén instaladas.

| MCP | Responsabilidad |
| --- | --- |
| filesystem | Lectura y búsqueda acotadas al proyecto |
| planner | Planificación adaptativa y clasificación de intención |
| ledger | Tareas, rondas, handoffs, recuperación, uso e integridad |
| delegate | Preparación y ejecución condicionada de especialistas (OpenCode auxiliar y Claude vía gateway, ambos con gates) |
| audit | Auditoría, remediación, validadores y certificación |
| router | Registro FAMR, decisiones, elegibilidad, consumo y diagnóstico |
| context7 (externo oficial) | Documentación vigente de librerías/APIs bajo demanda (architect, build, implementer, reviewer, reverse, tester) |
| playwright (externo oficial) | Navegación e inspección en perfil aislado (tester, implementer, reviewer); acciones con efectos tras aprobación |

El manifiesto MCP es `native/plugin/.mcp.json`. Los servidores se empaquetan en `native/dist/factory/runtime/`; el estado ledger/delegate/audit/router de sesión se configura en `${CLAUDE_PLUGIN_DATA}/ledger-state`. Usa el directorio efectivo reportado por doctor, no el del panel anterior.

**Paridad MCP (Misión III adicional, 2026-12-12):** Context7 y Playwright están integrados y certificados con evidencia en sesión real (coordinador y subagentes; ver coste de esquemas y límites en [17-mision-iii-paridad-mcp.md](docs/claude-native-factory/17-mision-iii-paridad-mcp.md)). REA se integra por su CLI oficial + skill preservada (reverse/architect): su MCP de 170 herramientas mide ~489k tokens de esquemas (inviable como base) y la vía por-agente no despachó en sesión real; el Auditor ya clasifica sus 170 herramientas si el operador lo registra en su scope. Playwright usa perfil aislado y binario fijado del caché local; el Auditor determinista clasifica cada herramienta externa (allow/ask/deny explícitos, fail-closed ante desconocidas; `browser_run_code_unsafe` denegado siempre).

**Misión IV (2026-12-12, ver [18-mision-iv.md](docs/claude-native-factory/18-mision-iv.md)):** (1) **REA-lite** propio sobre la CLI de REA (5 herramientas estáticas confinadas al proyecto, con evidencia; el dinámico queda fuera de lite bajo `ask`); (2) el Auditor **valida argumentos** (decoy fuera del proyecto, secretos en consultas Context7, URLs/subidas/capturas Playwright) y el sandbox enlaza solo `/etc` mínimo; (3) Playwright se lanza vía detector portable que **jamás descarga**; (4) Context7 **sí despacha** en hijos delegados sandbox (verificado en real); (5) `plan_task` gana modos **Quick/Adaptive/Deep** y el benchmark justo mismo-cliente no mostró ventaja adaptativa en entregas pequeñas (directo: mitad de invocaciones, mismos aciertos 6/8); (6) `models.py routes` expone la matriz de rutas por especialista y los perfiles `balanced` (canónico) y `premium` (preparado, **sin habilitar pago**) quedan guardados sin aplicar; (7) contingencia **LM Studio** preparada y deshabilitada en el registro (servidor apagado; acción exacta del operador en doctor/doc 18); (8) la auditoría Claude real por fin ejecuta (cuatro defectos corregidos: FK de identidad, ruta del adaptador por `argv[1]`, bind real del ejecutable, raíz por invocación) con fases 1–6 y validadores `pass`, pero el hunter de Ember trunca su JSON: la unidad de cobertura queda pendiente y la certificación sigue **`BLOQUEADO`**.

**Misión V — Estabilización RC ([19-mision-v.md](docs/claude-native-factory/19-mision-v.md)):** precedencia crítica del planificador (fullTeam/auditoría integral anulan Quick), contención canónica en el Auditor, REA-lite endurecido (grupo de procesos, concurrencia, redacción), Playwright offline sin descargas, matriz de rutas con veredictos honestos por capa y registro declarativo deshabilitado de las asignaciones canónicas, sondeo real de LM Studio en el repo (servidor apagado) y RC `0.1.0-rc.1`. La causa del descarte JSON del hunter se atribuyó entonces al modelo; la Misión VI demostró que la causa raíz estaba en nuestro adaptador.

**Misión VI — Cierre de RC2 ([20-mision-vi.md](docs/claude-native-factory/20-mision-vi.md)):** (1) el adaptador Claude entrega solo el `result` terminal auténtico del SDK —antes concatenaba todas las narraciones de la sesión y mezclaba prosa previa con el JSON final (reproducido con eventos sintéticos; 9 regresiones)— y exige evento terminal exitoso (sin él, o con `stop_reason=max_tokens`, hay error explícito); (2) intentos reales acotados de auditoría (precio 0 reverificado) llegaron a producir hallazgos/cobertura parcial pero terminaron `incomplete` por presupuesto de validación, cooldown del free tier y un turno de consumo desconocido: **sin certificación** y sin remediación (exige cobertura completa); (3) OpenCode Go verificado por su cliente oficial sin consumir inferencia; (4) LM Studio sigue apagado (una sola comprobación; contingencia no certificada); (5) REA-lite con inspección de symlinks fail-closed y rechazo de sensibles dentro del artefacto; (6) estos README actualizados.

**Misión VII — Reanudación y cierre RC3 ([21-mision-vii.md](docs/claude-native-factory/21-mision-vii.md)):** (1) `audit_run_real` resucita con `resumeRunId` fail-closed (mismo run/perfil/proyecto, semilla de consumo histórica jamás perdida, lock anti-duplicado); (2) el certificador exige `consumo_conocido_completo` (cero turnos desconocidos y cero reservas `settled_unknown`) e identidad efectiva sin borrar fallos históricos; (3) reanudación real única de A6: mecanismo probado sin repetir invocaciones, pero `incomplete` por deadline persistido y consumo desconocido —**sin certificación**—; (4) LM Studio apagado (una comprobación, sin descargas) y OpenCode Go verificado por cliente sin inferencia ni autorización nueva; asignaciones intactas; (5) log de auditoría sin fragmentos crudos (hashes/metadatos, rechazo de symlink) y REA-lite bajo bwrap opt-in fail-closed; (6) errata de `structured_output` del documento 20 (el SDK 0.3.322 sí lo declara; se expone tal cual, jamás como `text`).

**Misión VIII — Reconciliación definitiva ([22-mision-viii.md](docs/claude-native-factory/22-mision-viii.md)):** (1) P0 corregido: la reconciliación usa la relación persistida auditoría→segmento (snapshot `securityAuditGateway` + ledger `native-segments.json`), no el `thread_id` principal —las reservas consultadas por runId jamás reconciliaban—; consumo conocido/caché, desconocidas históricas exactas y pendientes por segmento; (2) procedencia por segmento con anti-ascenso contrato/simulación→real y criterio `procedencia_segmentos`; (3) lock de reanudación adquirido antes de las comprobaciones autoritativas, con robo solo ante propietario muerto demostrado; (4) ventana duración/invocaciones configurable desde el primer segmento (persistida, jamás extendida en silencio) y herramienta `audit_preflight`; (5) REA-lite bajo bwrap por defecto en el perfil del plugin, grant `ro` exigido y REA real verificado bajo aislamiento; (6) intento real acotado: modalidad/consumo/procedencia/presupuesto PASS reconciliados en 3 segmentos, pero **certificación NO alcanzada** (cobertura incompleta al reanudar e identidad de invocaciones sin filas del orquestador); LM Studio apagado y OpenCode Go sin autorización nueva.

**Misión IX — Cierre del orquestador y certificación funcional ([23-mision-ix.md](docs/claude-native-factory/23-mision-ix.md)):** (1) el invocador nativo persiste la identidad de **toda** invocación (registro inicial, sesión real y cierre en todo retorno terminal; ausencia de filas jamás es PASS); (2) la cobertura reanudable se completa: continuación opt-in de la ola quick entre segmentos del mismo run, resurrección de unidades diferidas por presupuesto/ola y barrido completo de owners frescos, sin ampliar presupuesto ni ventana persistidos; (3) `audit_preflight` autoritativo (asignado/habilitado/registrado/elegible/disponible/listo vía guard sin registrar, más ventana/deadline de reanudación); (4) reconciliación y certificación por motor (`tokensByEngine`, acumulado `artefacto + max(0, gateway − artefactoClaude)`) y `consumo_conocido_completo` también ante solicitudes gateway desconocidas; (5) aceptación sintética integral superada (preflight→parcial→negativas→reanudar→completar→certificar→remediar→recertificar) e intento real acotado con identidad/procedencia/presupuesto/validadores PASS pero **certificación NO alcanzada** (consumo desconocido histórico del upstream gratuito con 429 sostenido; cobertura real no completada); LM Studio apagado en un único chequeo y OpenCode Go sin autorización nueva.

## Flujo de trabajo

Ejemplo de planificación y revisión (consultivo):

```text
/factory:plan Analizar una API Java y proponer validaciones
/factory:build Organiza las tareas según el plan aceptado
/factory:reverse Reconstruye el flujo de autenticación
/factory:review Revisa el cambio propuesto y sus riesgos
/factory:test Define las pruebas requeridas y criterios de éxito
```

Para implementar, la sesión principal aplica cambios explícitamente autorizados, ejecuta las verificaciones permitidas y registra sus resultados reales. El plan no concede permisos de escritura ni certifica la ejecución.

### Ejemplos por stack

Marco honesto: **consultivo** = el plugin analiza/propone con herramientas de lectura y la sesión principal ejecuta; **verificado con proveedor real** solo donde la matriz lo indica. Ningún ejemplo de stack está "certificado" de extremo a extremo.

**Java / Spring Boot (consultivo).** En un proyecto Maven/Gradle: `/factory:plan Revisa este servicio Spring Boot y propone validaciones`, `/factory:review` sobre el diff, y las skills `spring-boot-architecture`/`java-build-quality` como referencia. No hay ejecución Maven automática por especialistas: la sesión principal corre `mvn verify` solo con tu autorización y reporta el resultado real. No verificado con proveedor real como flujo Java completo.

**TypeScript (consultivo).** Sobre un repo TS: `/factory:plan Analiza este paquete TypeScript`, `/factory:test` para el plan de pruebas; la sesión principal corre `npm test`/`tsc` con autorización. La suite propia del plugin (52/52) es TypeScript/Python verificado por contrato, pero eso valida la fábrica, no tu proyecto.

**Python (parcialmente verificado con proveedor real).** La tarea de análisis de la batería real (§Qué puede hacer) leyó un `codigo.py` vía delegado Claude real y respondió la excepción exacta; es evidencia de *análisis* real, no de implementación Python certificada.

## Ejemplo completo de desarrollo

Un flujo completo y honesto desde Claude Code con el plugin cargado (sesión temporal o instalado):

1. **Planificar** (consultivo): `/factory:plan Añade validación de entrada al endpoint X con pruebas`
2. **Revisar el plan** y decidir el roster; el plan no autoriza escritura.
3. **Implementar**: la sesión principal propone el diff; tú lo autorizas con los permisos de Claude Code. Los especialistas consultivos no escriben.
4. **Probar**: la sesión principal ejecuta la suite del proyecto (p. ej. `mvn verify`, `npm test`, `pytest`) solo con tu permiso y reporta salida real — jamás resultados inventados.
5. **Revisar**: `/factory:review` (solo lectura) y, si aplica, `/factory:security` para clasificar la solicitud.
6. **Auditar** (condicionado): la ruta de auditoría real (`audit_run_real`) exige tus gates de operador y presupuesto; en su defecto corre simulación determinista y se etiqueta como tal.
7. **Certificar**: `/factory:certify <runId>` evalúa la evidencia persistida con el certificador determinista. Un resultado *CERTIFICABLE* no sustituye aceptación humana ni declara certificación integral.
8. **Delegación externa opcional**: solo con gates del operador (env del proceso Claude), presupuesto persistido y proveedor elegible en el registro FAMR; hoy el único elegible verificado es OpenRouter gratuito para datos públicos.

Lo que este flujo **no** promete todavía: remediación Claude automática (bloqueada explícita), failover entre dos proveedores reales, ni certificación integral del núcleo.

## Modelos, proveedores y credenciales

FAMR no vende modelos ni incluye una suscripción. Cada proveedor tiene sus propias condiciones, cuotas y reglas de privacidad. Estado verificado el 2026-12-12:

| Proveedor | Estado real |
| --- | --- |
| OpenRouter | **Elegible**: `meta/muse-ember-1.1:free` con precio 0/0 reverificado en vivo, tools e identidad verificadas, benchmark ligero 3/3. Solo datos públicos |
| Groq | **Deshabilitado** en el registro: TPM free insuficiente para el motor Claude; vía OpenCode los `gpt-oss-*` fallan con herramientas (`search` not in request.tools) y `qwen3.8-27b` excede su ITPM gratuito; solo single-shot sin herramientas verificado. No usar como primario Claude |
| NVIDIA | **No habilitado**: sus términos gratuitos son solo de evaluación; producción prohibida en free tier. Clave aprovisionada ≠ autorización de inferencia |
| OpenCode Go | Suscripción del operador vía ejecutor OpenCode. Verificado por cliente oficial sin consumir inferencia: `opencode auth list` (credencial almacenada) y `opencode models` lista `opencode-go/deepseek-v4.1-flash` y `deepseek-v4-pro` (31 modelos). En FAMR esas filas están registradas **deshabilitadas** (asignación declarativa ≠ habilitación FAMR); ejecutarlas consume la suscripción del operador y no se hizo en auditorías de esta misión. Preservar cuota y saldo adicional desactivado. La CLI solo ofrece estadísticas **locales** (`opencode stats`), no la cuota remota oficial: el control de consumo propio es el ledger local de reservas, que no debe confundirse con la cuota real |
| OpenCode Free | Alternativas solo por mecanismos autorizados de OpenCode |
| LM Studio | Opcional y bloqueado por disponibilidad en contexto sin GUI: servidor apagado y su daemon no arranca headless (puerto 1234 sin escucha). Modelo instalado: `Qwen3-Coder-30B-A3B-Instruct` GGUF Q4_K_M (~18 GiB) sobre 60 GiB RAM + Intel Arc A770 (offload parcial viable). Sin descargas; lo inicia el operador en su sesión gráfica si lo desea |

La configuración **efectiva** por especialista se consulta con `python3 native/models.py routes --state-dir "$STATE"`: expone veredictos por capa (`ejecutable` solo con proveedor habilitado y modelo activo; las asignaciones canónicas `glm-5.3`/`opencode-go/*` figuran `registrado-deshabilitado` —declarativas—; la preferencia runtime Ember free es ejecutable salvo en `implementer`). Los subagentes nativos Claude usan `model: inherit` (sesión coordinadora): la asignación no fija el modelo ejecutado.

Los candidatos Groq observados en catálogo (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`) no constituyen ranking medido ni garantía. Nunca activar modelos con precio, cuota, gratuidad o privacidad no verificadas, ni habilitar "Use Balance" o consumo de pago sin autorización expresa.

### Claves de forma segura (sin variables sueltas)

1. Reúne tus claves fuera del repo en un archivo del operador (p. ej. `~/Downloads/Keys.txt`) — nunca en Git ni en este repositorio.
2. Aprovisiona con el canal estricto (lista cerrada de variables, escritura atómica 600, jamás evalúa shell):

   ```bash
   python3 scripts/provision-provider-secrets.py --source "$HOME/Downloads/Keys.txt"
   # escribe ~/.config/software-factory/secrets/providers.env (dir 700, archivo 600)
   # la salida solo lista NOMBRES de variables, jamás valores
   ```

3. Variables admitidas: `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `NVIDIA_API_KEY`, `OPENCODE_GO_API_KEY` y `FACTORY_PROVIDER_KEY_APMIX` (proveedor no identificado: se conserva **deshabilitada**, jamás registrarla ni transmitirla).
4. Registra proveedores solo con referencias `env:NOMBRE` vía `models.py provider-connect` o la importación con hashes (abajo). El gateway lee el valor en su proceso; los especialistas reciben **credenciales efímeras acotadas por política** (modelos permitidos, techo de tokens, clasificación), revocadas al terminar.
5. Verifica permisos antes de publicar: el launcher rechaza el archivo si no es 600. Nunca uses `source` sobre el archivo de secretos fuera de los scripts provistos, ni pegues claves en prompts, logs o issues.

El estado FAMR canónico de referencia quedó instalado en `~/.local/state/factory-gateway` (openrouter habilitado, groq deshabilitado con el motivo en su nombre). Un favorito no es una asignación, y un modelo en catálogo no es necesariamente elegible. El gateway no se activa desde `/factory:gateway`: lo arranca el operador con `scripts/run-factory-gateway.sh`.

## Administración desde terminal

La CLI humana es `native/models.py` (empaquetada como scripts/models.py en el plugin). Consulta primero `python3 native/models.py --help` y la ayuda de cada subcomando. El directorio --state-dir debe ser el estado nativo canónico y no solaparse con el estado original.

| Subcomando | Función |
| --- | --- |
| export | Exportar configuración sin claves |
| import | Previsualizar o aplicar propuesta con ambos hashes |
| revert | Restaurar respaldo de configuración |
| migrate-from-original | Exportar configuración anterior en solo lectura |
| catalog | Consultar catálogo declarado |
| validate | Validar propuesta JSON |
| discover | Descubrir catálogo declarado |
| provider-connect / provider-revoke | Autorizar/revocar proveedor por canal humano |
| quota-view / decisions-view | Consultar cuotas, consumo y decisiones/intentos persistidos |
| sandbox-grant / sandbox-revoke / sandbox-grants-view | Administrar grants bwrap de la ruta Claude real |
| gateway-issue-token / gateway-revoke-token / gateway-tokens-view | Administrar credenciales de ejecución; nunca publicar tokens |
| recover-model | Recuperación de estado con motivo explícito |

Ejemplo de exportación y previsualización (sustituye STATE por la ruta exacta reportada por doctor):

```bash
cd "$FACTORY_REPO"
python3 native/models.py export --state-dir "$STATE" --out propuesta.json
python3 native/models.py validate --file propuesta.json
python3 native/models.py import --state-dir "$STATE" --file propuesta.json
```

Guarda propuestas y exportaciones fuera del repositorio público. Para aplicar una propuesta revisada, añade --apply --expect-hash y --expect-proposal-hash con los dos hashes reales de la previsualización. No usar hashes inventados. Consulta el [manual de modelos](docs/claude-native-factory/10-manual-modelos.md) y [FAMR](docs/claude-native-factory/11-famr-router.md).

## Diagnóstico

- **Dentro de Claude Code:** `/factory:doctor` (capacidades y bloqueos reales por servidor, incluye router), `/factory:status`, `/factory:quota`, `/factory:usage`.
- **Desde terminal:** `python3 native/models.py quota-view --state-dir "$STATE"` y `decisions-view` muestran consumo, cooldowns, decisiones e intentos persistidos sin inferencia.
- **Gateway:** arranque con `scripts/run-factory-gateway.sh` o `scripts/factory-claude.sh gateway start`, salud en `GET /healthz` (loopback). Un `403` por credencial ausente/revocada con registro presente es comportamiento fail-closed correcto, no una caída.
- **Estado unificado:** gateway, ledger/MCP, delegador, router y auditor comparten **una** SQLite vía un resolver único (`FACTORY_NATIVE_STATE_DIR` > `FACTORY_GATEWAY_STATE_DIR` > `FACTORY_STATE_DIR`); `/healthz` y `router_status` reportan `stateDir`/`stateSource`/`dbPath`. Solape o estado no canónico ⇒ fail-closed, jamás dos bases silenciosas.
- **LM Studio apagado:** `curl 127.0.0.1:1234` rc=7 es el estado esperado hasta que el operador inicie el servidor. Cuando esté activo: `python3 scripts/lmstudio-probe.py --state-dir "$STATE"` (identidad/stream/tools/JSON/uso; jamás arranca el servidor ni reintenta resultados desconocidos).
- **Auditoría `famr_blocked` en especialistas OpenCode:** `reverse`/`build`/`implementer` con asignación `opencode-go/*` están deshabilitados en FAMR por diseño; el log diagnóstico (`FACTORY_AUDIT_DEBUG_LOG`, 0600) lo registra. No es una caída del gateway.
- **Errores frecuentes honestos:** `429 rate_limit_exceeded` (cuota del proveedor: aplica cooldown automático), identidad observada distinta a la autorizada (502, no se entrega contenido), uso no reportado por el upstream (502 + `settled_unknown`, jamás se inventa 0/0).

## Seguridad y certificación

- El auditor determinista clasifica las herramientas con hooks PreToolUse/PostToolUse; no sustituye aislamiento de procesos. La ruta Claude real exige sandbox bwrap con binds validados (o reconocimiento explícito y auditado del operador sin sandbox); `network=loopback-only` **no** es aislamiento de red real y no se vende como tal.
- Las rutas externas están deshabilitadas por defecto y requieren gates del operador, política persistida por credencial y presupuesto. Una reserva estimada no garantiza un límite exacto de tokens del proveedor.
- La identidad, el consumo y todo resultado desconocido se reconcilian contra las reservas del gateway (`settled_unknown` invalida el éxito, incluidos requests auxiliares).
- La certificación distingue declared, runtime, observed, simulación y contrato. El evaluador rechaza evidencia insuficiente; un resultado CERTIFICABLE no sustituye aceptación humana.
- No desactivar controles de permisos ni aprobar herramientas de forma global. No presentar capacidades pendientes como funcionales.
- **Certificación por componentes (Misión III, 2026-12-12):** A núcleo funcional con un proveedor = PASS funcional (E2E real con OpenRouter gratuito); B contingencia multipro-proveedor = BLOQUEADO (un solo proveedor elegible); C auditoría/remediación = NO certificado (`audit_run_real` incomplete/provider_unavailable; certificador `BLOQUEADO`). La certificación integral **no** se declara y ASE sigue bloqueado hasta cumplir B y C.
- **Actualización Misión VI:** la causa raíz del descarte JSON era nuestro adaptador (concatenaba narraciones con el `result` final); corregido y probado sintéticamente. Aun así la auditoría real acotada no completó cobertura ni consumo íntegramente conocido (Quick: `validation_budget_exhausted`; standard: cooldown del proveedor free + `settled_unknown`), por lo que **C sigue NO certificado**, sin remediación y `BLOQUEADO` el certificador. B sigue bloqueado (un solo proveedor elegible; LM Studio apagado). ASE bloqueado.
- **Actualización Misión IV:** C sigue NO certificado, pero por causa distinta y ya diagnosticada: `audit_run_real` ejecuta de verdad (fases 1–6, `ledger/findings=pass`, presupuesto reconciliado) y queda `incomplete` solo por la salida JSON truncada del hunter de Ember (sin fingerprint no hay remediación posible); el certificador responde `BLOQUEADO` (`identidad_invocaciones`, `estado_terminal_completo`). B sigue bloqueado (un solo proveedor elegible; LM Studio preparado pero apagado/deshabilitado).

## Validación y desarrollo

Desde la raíz, con artefacto válido:

```bash
python3 native/test_pilot.py
python3 scripts/provision-provider-secrets.test.py
claude plugin validate native/dist/factory --strict
claude plugin validate native/dist --strict
(cd control-center && npm run verify)
git diff --check
```

Revisión de referencia (2026-12-13, Misión VI): **63/63** pruebas nativas (también con `-W error::ResourceWarning`), **8/8** de aprovisionamiento, dos validaciones estrictas PASS y `npm run verify` del backend en PASS (rc=0). El backend completo (`npm run verify`) es evidencia de la modalidad anterior, no aceptación productiva de la edición nativa. Actualiza estos números únicamente tras ejecutar la suite sobre el HEAD que se documenta. El README debe reflejar el estado real, no objetivos futuros.

Estructura: `native/` (plugin, runtime, builder y tests), `control-center/` (backend y UI histórica), `scripts/` (administración, provisioner e instalador clásico), `.opencode/` (agentes, skills y comandos clásicos), `docs/` (manuales, arquitectura y evidencia).

## Modalidades anteriores

La guía de la edición web y del instalador OpenCode clásico se conserva íntegra en [README-legacy.md](README-legacy.md). Consulta también el [manual del Control Center](control-center/README.md) y la [guía de usuario](docs/GUIA-USUARIO-CONTROL-CENTER.md).

No es necesario desplegar, desinstalar ni migrar la base de datos del Control Center para probar el plugin nativo. Mantener el servicio anterior como alternativa hasta la aceptación de paridad.

## Documentación técnica

- [Estado de fases](docs/claude-native-factory/01-estado-de-fases.md)
- [Auditor y hooks](docs/claude-native-factory/02-auditor-hooks.md)
- [Orquestación nativa](docs/claude-native-factory/03-orquestacion-nativa.md)
- [Manual de modelos](docs/claude-native-factory/10-manual-modelos.md)
- [Router FAMR](docs/claude-native-factory/11-famr-router.md)
- [Delegación Claude real y proveedores](docs/claude-native-factory/13-fase-b-claude-real-y-famr.md)
- [Fase I–II: identidad, uso, presupuesto, sandbox, secretos](docs/claude-native-factory/14-fase-i-ii.md)
- [Fases III–VII: contingencia, benchmark, E2E, instalación, ASE](docs/claude-native-factory/15-mision-ii-fases-iii-vii.md)
- [Misión III: estado unificado, instalación, especialistas, certificación por componentes](docs/claude-native-factory/16-mision-iii.md)
- [Misión III adicional: paridad MCP Context7/Playwright/REA](docs/claude-native-factory/17-mision-iii-paridad-mcp.md)
- [Misión IV: REA-lite, validación del Auditor, benchmark justo, rutas efectivas, contingencia LM Studio y auditoría real ejecutable](docs/claude-native-factory/18-mision-iv.md)
- [Misión V: estabilización RC, precedencia crítica, contención canónica, rutas efectivas y sondeo LM Studio](docs/claude-native-factory/19-mision-v.md)
- [Misión VIII: reconciliación por segmento (P0 `thread_id`), ledger de procedencia, lock con propiedad verificable, ventana configurable + `audit_preflight`, REA real bajo bwrap y RC4](docs/claude-native-factory/22-mision-viii.md)
- [Misión IX: persistencia de identidad de invocaciones, cobertura reanudable, `audit_preflight` autoritativo, reconciliación por motor, aceptación integral sintética/real acotada y RC5](docs/claude-native-factory/23-mision-ix.md)
- [Misión X: reconciliación `tokensByEngine`, clasificación de consumo del gateway, `audit_preflight` completo, identidad efectiva enlazada, aceptación real no ejecutada por bloqueo externo y RC6](docs/claude-native-factory/24-mision-x.md)
- [Cierre técnico de RC6: identidad efectiva enlazada a decisiones del gateway, consumo ambiguo en contingencia, estabilidad de pruebas y lista de aceptación](docs/claude-native-factory/25-cierre-tecnico-rc6.md)
- [Misión VII: auditorías reanudables (`resumeRunId`), certificador con consumo conocido completo, REA-lite bajo bwrap opt-in, errata `structured_output` y RC3](docs/claude-native-factory/21-mision-vii.md)
- [Misión VI: causa raíz del JSON (adaptador Claude), auditoría real acotada, REA-lite fail-closed y RC2](docs/claude-native-factory/20-mision-vi.md)
- [Backlog de ingeniería adaptativa ASE](docs/claude-native-factory/06-backlog-ase.md)
- [Licencia](LICENSE)

Los documentos históricos representan checkpoints, no necesariamente el estado del último commit. Ante discrepancias prevalecen el código actual, las pruebas reproducibles y la matriz actualizada del README. Cada incremento funcional debe actualizar su documentación correspondiente en el mismo cambio.
