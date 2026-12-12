# Misión III — Estado unificado, instalación funcional, especialistas y certificación por componentes

Fecha de evidencia: 2026-12-12. Este documento registra el resultado real de la
Misión III (§1–§10). Distingue implementado, verificado por contrato, sintético,
real y certificado. Ninguna cifra procede de ejecuciones no realizadas.

## §1 Estado FAMR/MCP unificado (commit `41cd6a7`)

- Resolver único `native/runtime/state-dir.mts` (`resolveNativeStateDir`),
  compartido por gateway, ledger/MCP, delegador, router y auditor vía el
  builder. Precedencia: `FACTORY_NATIVE_STATE_DIR` >
  `FACTORY_GATEWAY_STATE_DIR` > `FACTORY_STATE_DIR`. Directorio canónico o
  solape inválido ⇒ fail-closed (nunca dos bases silenciosas).
- El gateway normaliza `FACTORY_STATE_DIR` para el consumidor histórico
  (`control-center/database.js`); `/healthz` y `router_status` reportan
  `stateDir`, `stateSource` y `dbPath`.
- Regresión `test_missionIII_unified_native_state`: tarea del ledger →
  credencial del delegador → gateway real, misma SQLite usando solo
  `FACTORY_NATIVE_STATE_DIR`.

## §2 Carga estricta de secretos (commit `f076a1d`)

`scripts/run-factory-gateway.sh` ya no usa `source` ni evalúa shell. Parser
estricto de datos: propiedad del euid, modo 600, sin symlinks, lista cerrada de
variables, charset de valores acotado, duplicados/malformados rechazados
(código 2). Solo se inyectan los proveedores habilitados en
`FACTORY_GATEWAY_PROVIDERS`. `FACTORY_PROVIDER_KEY_APMIX` se reconoce pero
**nunca** se inyecta (proveedor no identificado, deshabilitado).
`FACTORY_GATEWAY_DRY_RUN=1` lista nombres sin valores.

## §3 Reconciliación de consumo (commit `e3c8d7e`)

- Diagnóstico del input-0 de OpenRouter: ese upstream **no** reporta uso en
  `message_start`; `input_tokens` llega en `message_delta`. El parser ahora
  acepta el input del delta cuando el start falta o es 0 (jamás inventa 0/0:
  sin uso ⇒ 502 + `settled_unknown`).
- Tokens de caché estilo Anthropic (`cache_read_input_tokens` /
  `cache_creation_input_tokens`) son **adicionales** a `input_tokens` y ahora
  cuentan en el presupuesto acumulado (gateway y router-guard; fila con caché
  inválida ⇒ se desconfía y se usa `max_tokens`). En payloads OpenAI los tokens
  cacheados son subconjunto de `prompt_tokens` y no se extraen (sin doble
  conteo).
- Política de credencial malformada: emisión exige `maxTokens` +
  `allowedModels` no vacío; el gateway rechaza con 403 las políticas con forma
  inválida. Excepción de sandbox sin aislamiento queda explícita y auditada;
  `network=loopback-only` **no** es aislamiento de red real.
- Regresión `test_missionIII_cache_counts_in_budget_and_policy_shape` y
  corrección del `ResourceWarning` (stdout sin cerrar) en la suite.

## §4 Instalación funcional (commit `607d208`)

- Lanzador operador `scripts/factory-claude.sh`: `init`, `doctor`,
  `gateway start|stop|status`, `start` (Claude Code con el plugin),
  `config`, `recover`, `update`, `rollback`. Token del gateway local en el
  estado (0600, jamás impreso). `start` retira `FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL`
  heredado (advertencia visible): la ruta operativa nunca es unsandboxed por
  accidente.
- Ciclo marketplace **verificado en HOME temporal**: `marketplace add` →
  `install` → `list` (habilitado) → `update` → `uninstall --keep-data` →
  `marketplace remove`. `claude plugin details` reporta 35 skills, 7 agentes,
  2 hooks y 6 MCP. La instalación persistente en el HOME real **no** se ejecutó:
  sigue siendo decisión/acción del operador.
- Regresión `test_missionIII_factory_claude_launcher_lifecycle`.

## §5 Siete especialistas (estado del operador, canal humano `models.py`)

Asignaciones productivas canónicas **preservadas** desde el Control Center
original (solo lectura) y aplicadas con preview + doble hash (respaldo
`model-config-backup-20261212T161535.json` en el estado canónico):

| Especialista | Asignación canónica preservada |
| --- | --- |
| architect / reviewer / cloud-arbiter | claude `glm-5.3`, workspace-write, automatic |
| build / implementer / reverse / tester | opencode `opencode-go/deepseek-v4.1-flash`, workspace-write, automatic |

Preferencias de routing para los 7 (claude: free-only/público/1M tokens;
implementer: subscription+free). El perfil `economic` (OpenRouter Ember
gratuito para architect/build/reviewer/tester/reverse/cloud-arbiter;
**implementer excluido** por ser rol de escritura) es **solo de evaluación**:
no es productivo y aplicar perfiles sigue exigiendo el comando humano de
perfil. Hallazgo de diseño: la delegación Claude real es **read-only**;
`implementer` con grant RW es bloqueado por la ruta (verificado).

## §6 Certificación E2E por componentes (un proveedor)

Evidencia: ejecución real 2026-12-12 contra una **copia** del estado canónico
con asignaciones de evaluación (architect/reviewer → Ember, grant bwrap RO),
proyecto sintético con defecto y tests. Pasos verificados: precio 0/0 en vivo,
grant sandbox, planner, tarea/ronda, defecto reproducido (1 failed),
delegación real architect (expresión correcta, uso conocido, caché ahora
visible), handoff persistido con SHA-256, fix aplicado por la sesión
principal, pytest 2 passed, delegación real reviewer, revalidación +
integridad OK, `finish_run` succeeded. 19 intentos `success`, reservas
liquidadas (3 `settled_unknown` en la ventana de auditoría).

| Componente | Veredicto honesto |
| --- | --- |
| A. Núcleo funcional (un proveedor) | **PASS funcional** según la evidencia anterior |
| B. Contingencia multipro-proveedor | **BLOQUEADO**: un solo proveedor elegible (OpenRouter); la matriz sintética de la Fase III no sustituye rutas reales |
| C. Auditoría + remediación | **NO certificado**: `audit_run_real` terminó `incomplete`/`provider_unavailable`; el certificador determinista respondió `BLOQUEADO` (no se altera ningún veredicto) |

La certificación integral sigue **sin declararse**. ASE permanece bloqueado
(§10).

## §7 Segundas rutas de inferencia

- **Groq vía OpenCode**: `gpt-oss-120b` y `gpt-oss-20b` fallan con herramientas
  (`attempted to call tool 'search' which was not in request.tools`);
  `qwen/qwen3.8-27b` excede su ITPM gratuito (7000 < prompt de OpenCode).
  Single-shot sin herramientas sí funcionó (marcador correcto, ~4 s). Por
  tanto: **sin cambios en el registro** (Groq sigue deshabilitado; motivo
  actualizado en su `display_name`). Tampoco sirve para el motor Claude
  (TPM free insuficiente + auxiliares no reconciliables, Fases II–III).
- **LM Studio**: servidor apagado; el daemon no arranca desde este contexto
  sin GUI (`lms server start` timeout, puerto 1234 sin escucha). Modelo local
  instalado: `Intel/Qwen3-Coder-30B-A3B-Instruct-128x1.8B-Q4_K_M.gguf`
  (~18 GiB, MoE 30B/3B). Hardware: 60 GiB RAM, Ryzen 9 5900X, GPU Intel Arc
  A770 (sin `nvidia-smi`). Recomendación: ese modelo ya instalado es la clase
  correcta para código con herramientas (formato compatible OpenAI); con
  VRAM menor que el modelo completo operará con offload parcial a RAM
  (viable, más lento). **No se descargó nada.** Para usarlo, el operador
  inicia la app/servidor LM Studio en su sesión gráfica.
- **OpenCode Go**: la CLI ofrece estadísticas **locales** (`opencode stats`,
  sesiones/tokens/coste registrado en local), no la cuota remota oficial. No
  existe subcomando de cuota Go consultable sin inferencia; se mantiene el
  ledger local de reservas como control de consumo **propio**, distinguido de
  la cuota real del proveedor. `Use Balance` permanece desactivado; no se
  hizo inferencia Go nueva en esta misión.
- **NVIDIA**: sin cambios. Términos gratuitos de solo evaluación; producción
  prohibida ⇒ deshabilitado, sin inferencia.

## §8 Benchmark progresivo Ember (tradicional vs adaptativo)

Fixtures Python sintéticas (4 tareas × 2 tests), modelo
`openrouter/meta/muse-ember-1.1:free` (precio 0/0 re-verificado). Tradicional:
una petición directa al gateway FAMR (credencial `models.py gateway-issue-token`,
temperature 0), el harness escribe el código y corre pytest. Adaptativo: flujo
de fábrica real (delegación architect con herramientas en sandbox RO → la
sesión aplica → tests → un ciclo de retroalimentación con ronda nueva).

| Tarea | Tradicional (1 invocación) | Adaptativo (delegación real) |
| --- | --- | --- |
| iva_fix | FAIL 2/2 reps (salida ~1230 tokens sin bloque útil; el razonamiento consume `max_tokens`) | **PASS** (3 invocaciones, 10.4 s) |
| slugify_impl | PASS 2/2 | FAIL (proceso adaptador fallido tras 26 invocaciones; inestabilidad upstream) |
| csv_parse | PASS | **PASS** |
| merge_ranges | PASS | **PASS** |

Medianas: tradicional 4.8 s / 1 invocación; adaptativo 21.4 s / 8 invocaciones
(mucho mayor consumo por caché del bucle CLI: ~171k tokens de caché en total
frente a 232 del brazo tradicional). Nota de integridad: durante corridas
largas el tier gratuito devolvió `provider-cooldown` (contingencia agotada con
un solo proveedor); los datos de la tabla provienen de corridas completas sin
cooldown, espaciadas (tradicional y adaptativo en ejecuciones separadas). El
harness adaptativo **no** puede editar vía el especialista: la delegación
Claude real es read-only (§5), así que el brazo adaptativo es el flujo real de
la fábrica (diagnóstico delegado + aplicación de la sesión principal), no
edición autónoma.

## §9 Documentación y verificación

- Este documento, README principal (gateway estricto + `factory-claude`,
  instalación verificada en HOME temporal, especialistas/perfil de evaluación,
  proveedores, estado unificado, certificación por componentes) y comandos
  `gateway`, `doctor`, `config`, `models`, `usage` sincronizados.
- Verificación sobre el HEAD documentado: suite nativa 56/56 con
  `-W error::ResourceWarning`, aprovisionamiento 8/8, `claude plugin validate`
  estricto ×2 PASS, `control-center npm run verify` exit 0, `git diff --check`
  limpio. Escaneo de secretos sobre los diffs antes de publicar; push normal
  (sin `--force`), preservando los untracked preexistentes.

## §10 ASE

Sigue **bloqueado**: el núcleo no está certificado integralmente (§6: B y C
pendientes). No se inició ingeniería ASE.

## Acciones humanas pendientes (indispensables)

1. Instalación persistente del plugin en el HOME real, si se desea (ciclo ya
   verificado en HOME temporal; `scripts/factory-claude.sh start` es la vía).
2. Iniciar LM Studio (app/servidor) en la sesión gráfica si se quiere la ruta
   local; el contexto headless no puede levantar su daemon.
3. Aplicar el perfil `economic` solo si se acepta explícitamente su carácter
   de evaluación (nunca productivo); las asignaciones canónicas quedan
   preservadas.
4. Segundo proveedor elegible real (B) y cierre de auditoría/remediación (C)
   antes de cualquier certificación integral o de ASE.
