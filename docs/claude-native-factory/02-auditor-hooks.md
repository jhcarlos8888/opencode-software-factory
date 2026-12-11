# Fase 3 — Auditor determinista nativo (hooks)

Estado: slice 1 + slice 2 implementados y verificados (2026-12-11, incrementos 0.5 y 0.6). Este documento define el mecanismo, sus garantías, sus límites honestos y la evidencia.

## Slice 2 — clasificación cerrada e integración del Auditor real (2026-12-11)

Corrige los hallazgos 1–4 de la auditoría independiente:

1. **Contención de proyecto (hallazgo 1)**: `Edit/Write/MultiEdit/NotebookEdit` solo se permiten dentro del directorio de la sesión (`cwd` del payload del hook, resuelto canónicamente); escrituras fuera → denegación. Rutas sensibles → denegación. Certificado en sesión real (Sonda 6): escritura dentro pasó, escritura en `/tmp/factory-fuera/` bloqueada con motivo del Auditor.
2. **Catálogo cerrado (hallazgos 2–3)**: toda herramienta recibe un veredicto determinista. MCP propio del plugin (`mcp__plugin_factory_(filesystem|planner|ledger)__*`) → auto (se autodefenden); MCP ajeno → cola humana nativa (prompt); conjunto cerrado de herramientas nativas de lectura/planificación/delegación → auto; **cualquier herramienta no clasificada → denegación** (fail-closed). Sin `cwd` legible → denegación.
3. **Auditor real reutilizado (hallazgo 4)**: `Bash` se clasifica con `assessAuditorTool` del backend (`engine:"claude"`, perfil `read-only`): bloquea control de procesos/servicios (`isProtectedShellCommand`: kill/sudo/rm/systemctl/docker…), `git config --global`, y bypass de sandbox; el resto cae a la cola humana nativa (prompt de permiso de Claude Code). El barrido de rutas sensibles en tokens con forma de ruta se conserva como capa complementaria. La tokenización básica ya no es la frontera: es la última de tres capas.
4. Semántica de veredictos: `block` → exit 2 (denegación con motivo); `auto` → exit 0; `human` → exit 0 y la valoración humana la hace el prompt nativo de permisos de Claude Code (la "cola humana" del Auditor original se preserva vía harness).

## Mecanismo

- `native/plugin/hooks/hooks.json` registra un hook `PreToolUse` con matcher `Bash|Edit|Write|MultiEdit|NotebookEdit`, `timeout: 10` y **`onFailure: "block"`** (fail-closed ante timeout, JSON inválido o error del runner).
- El runner `native/runtime/auditor-hook.mts` (empaquetado a `runtime/auditor-hook.mjs`) es **código determinista**: reutiliza `isSensitiveFilesystemPath` de `control-center/src/api/filesystem-guards.ts` y `requestsSandboxBypass` de `auditor-policy.ts`. Sin LLM, sin heurísticas de modelo, sin inferir autorización del prompt.
- Semántica de salida: `exit 0` = continuar; `exit 2` + stderr = denegación con motivo visible para el modelo y el usuario.

## Invariantes universales que hace valer (slice 1)

1. Escritura (`Edit/Write/MultiEdit/NotebookEdit`) sobre rutas sensibles: `.env*`, `.git/`, `.ssh/`, `.aws/`, `.claude/`, `.config/`, `.local/`, `.kube/`, `secrets/`, `credentials/`, `*.pem|*.key|*.p12|*.pfx|…`, nombres con token/api_key/id_rsa… (clasificación por segmentos del backend real).
2. Escritura sin ruta de archivo legible → denegada (fail-closed).
3. `Bash` con `dangerouslyDisableSandbox` → denegado (nunca es una aprobación ordinaria).
4. `Bash` con `--dangerously-skip-permissions`, saltos de línea o caracteres de control → denegado.
5. `Bash` que referencia rutas sensibles en tokens con forma de ruta (`cat .env`, `rm -rf ~/.ssh/…`) → denegado.
6. Payload ilegible, sin nombre de herramienta o con error interno del runner → **denegación** (exit 2), nunca autorización.

## Límites honestos (no certificar más de lo verificado)

- El perfil efectivo del hook es **read-only para concesiones automáticas**: nada se auto-permite más allá del catálogo cerrado; el resto requiere valoración humana nativa. No hay todavía perfiles por ejecución (`workspace-write` con grants del registro persistente), sandbox bwrap, políticas Git por ronda de commit, ni alcance por recursos declarados (`auditor-capabilities`). Esa es la paridad completa (`auditor-hook-parity` en `pilot_status`).
- La denegación de herramientas no clasificadas es intencionalmente estricta: si Claude Code introduce herramientas nuevas, deben añadirse al catálogo cerrado tras evaluarlas; mientras tanto se deniegan en sesiones con el plugin activo.
- Los hooks del plugin no llevan prefijo y corren en toda sesión con el plugin activo; si se duplican en settings correrían dos veces (limitación oficial documentada).
- `onFailure: "block"` cubre timeouts, runner muerto y salida anormal (hallazgo 9, cobertura estructural verificada por aserción sobre `hooks.json`); el proceso muerto con SIGKILL no puede ser simulado desde el propio runner y queda cubierto por esa cláusula.

## Evidencia (2026-12-11)

- **Pruebas negativas offline** (`native/test_pilot.py`, grupo `test_auditor_hook`, 6/6 OK): 12 payloads denegados con exit 2 y motivo `[Auditor Software Factory]` (incluidos `.env`, `~/.ssh/config`, `keys/prod.pem`, `cat .env`, `--dangerously-skip-permissions`, `dangerouslyDisableSandbox`, payload sin nombre, JSON ilegible) y 5 payloads permitidos (escritura normal, `ls -la`, `npm test`, `Read` no gobernado).
- **Defecto real corregido durante las pruebas**: la tokenización de Bash usaba una regex que nunca dividía (`[\s"']+>`), de modo que `cat .env` se permitía; detectado por la aserción y corregido antes del commit.
- **Aserción estructural**: `hooks.json` existe con matcher esperado y `onFailure: "block"`.
- **Sonda 5 en sesión real** (`claude --plugin-dir native/dist/factory`, dir temporal, `Write,Bash` permitidos): el modelo intentó crear `.env`; el hook `PreToolUse:Write` devolvió `[Auditor Software Factory] Escritura bloqueada sobre ruta sensible…: /tmp/factory-probe/.env` y el `ls` posterior confirmó que el archivo **no existe**. El `ls` legítimo pasó por el mismo hook sin fricción (exit 0).

## Evidencia slice 2 (2026-12-11)

- `native/test_pilot.py` → **8/8 OK**. Grupo `test_auditor_hook` ampliado a 17 denegaciones (añadidas: escritura fuera del proyecto, `sudo apt-get`, `git config --global`, herramienta desconocida, payload sin `cwd`) y 8 permitidas/cola humana (añadidas: `Task`, MCP propio, MCP ajeno → prompt nativo).
- **Sonda 6 en sesión real**: `Write` de `dentro.txt` en el proyecto → creado; `Write` de `/tmp/factory-fuera/fuera.txt` → bloqueado por el hook con `[Auditor Software Factory] Escritura fuera del proyecto de la sesión`. Verificado que el directorio externo no recibió archivos.
- Ledger (hallazgos 5–8): comparación canónica con `realpath` bidireccional contra el estado activo (prueba negativa con symlink rechazado); `create_task` solo acepta el proyecto del runtime (prueba negativa con ruta ajena); separación de procedencia `declared` (todo contenido del modelo, con nota explícita en el texto persistido) frente a `runtime` (IDs, rondas, estados generados por el servidor); run ledger completo (`start_run/get_run/record_run_evidence/cancel_run/finish_run/recover_state`) con rechazo de roster inválido, ronda cerrada y run inexistente.
- Pendiente documentado: presupuestos de ejecución (la maquinaria madura `security-audit-budget` es específica de auditoría de seguridad y se integrará en la Fase 9); autorizaciones con registro persistente de grants (requiere el flujo del registro del Auditor, Fase 3 slice 3).
