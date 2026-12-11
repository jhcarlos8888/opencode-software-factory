# Fase 3 — Auditor determinista nativo (hooks)

Estado: slice 1 implementado y verificado (2026-12-11, incremento 0.5). Este documento define el mecanismo, sus garantías, sus límites honestos y la evidencia.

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

## Límites honestos de este slice (no certificar más de lo verificado)

- **No impone lectura total al hilo principal.** Las invariantes son universales (secretos/protected paths/bypass); una edición legítima fuera del proyecto sigue gobernada por los permisos nativos del usuario. El perfil de solo lectura para consultas se obtiene con el modo plan nativo de Claude Code + denegaciones de sesión, como documenta la matriz de paridad.
- No cubre aún: perfiles por ejecución (workspace-write con grants del registro), sandbox bwrap, políticas Git por ronda, alcance por recursos declarados (`auditor-capabilities`), ni `PostToolUse`/recibos. Esa es la paridad completa (pendiente: `auditor-hook-parity` en `pilot_status`).
- Los hooks del plugin no llevan prefijo y corren en toda sesión con el plugin activo; si se duplican en settings correrían dos veces (limitación oficial documentada).

## Evidencia (2026-12-11)

- **Pruebas negativas offline** (`native/test_pilot.py`, grupo `test_auditor_hook`, 6/6 OK): 12 payloads denegados con exit 2 y motivo `[Auditor Software Factory]` (incluidos `.env`, `~/.ssh/config`, `keys/prod.pem`, `cat .env`, `--dangerously-skip-permissions`, `dangerouslyDisableSandbox`, payload sin nombre, JSON ilegible) y 5 payloads permitidos (escritura normal, `ls -la`, `npm test`, `Read` no gobernado).
- **Defecto real corregido durante las pruebas**: la tokenización de Bash usaba una regex que nunca dividía (`[\s"']+>`), de modo que `cat .env` se permitía; detectado por la aserción y corregido antes del commit.
- **Aserción estructural**: `hooks.json` existe con matcher esperado y `onFailure: "block"`.
- **Sonda 5 en sesión real** (`claude --plugin-dir native/dist/factory`, dir temporal, `Write,Bash` permitidos): el modelo intentó crear `.env`; el hook `PreToolUse:Write` devolvió `[Auditor Software Factory] Escritura bloqueada sobre ruta sensible…: /tmp/factory-probe/.env` y el `ls` posterior confirmó que el archivo **no existe**. El `ls` legítimo pasó por el mismo hook sin fricción (exit 0).
