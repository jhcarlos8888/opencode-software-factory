# 28 — Instalación y primer uso operativo (RC8, §4 de la autorización del propietario)

> Sin nueva misión ni RC9: esta entrega cierra la aceptación operativa autorizada
> sobre RC8 (`0.1.0-rc.8`). No declara certificación integral (sigue bloqueada;
> ASE no iniciado).

## 1. Coordinador alternativo con LM Studio (configuración global intacta)

- `factory-claude coordinator lmstudio [PROYECTO] [-- args...]` genera
  `~/.local/state/factory-gateway/coordinator-lmstudio-settings.json` (0600) y
  ejecuta `claude --settings <archivo>` en el proyecto indicado.
- El bloque `env` del archivo (base `http://127.0.0.1:1234`, modelo
  `qwen3-coder-30b-a3b-instruct-q4km-autoround` en todos los slots y
  `CLAUDE_CODE_SUBAGENT_MODEL`) tiene precedencia sobre el `env` de
  `~/.claude/settings.json` para ese proceso; la configuración global **no se
  modifica** (verificado: el archivo del coordinador Go sigue con
  `glm-5.3`/OpenCode Go; la cuota semanal Go seguía agotada en la aceptación).
  Las variables de shell NO bastan (settings.json las pisa), por eso `--settings`.
- Capas separadas también en el código: el coordinador es solo el modelo de la
  sesión principal; no cambia asignaciones, perfiles ni gateway. El token del
  gateway nunca sustituye credenciales de ejecución.
- Verificado: `test_rc8_coordinator_lmstudio_fixture`; chat real respondió
  (`LISTO`) desde el modelo local.

**Limitación honesta (CR-1e):** en tres intentos headless el coordinador local
no completó una tarea autónoma de herramientas (`Write`): se negó alegando
falta de permisos pese a `--permission-mode bypassPermissions`, o delegó en el
subagente `factory:implementer`, que sí ejecutó una lectura MCP
(`mcp__plugin_factory_filesystem__read_file`) antes del timeout. El chat y las
llamadas MCP ocurren; la fiabilidad agéntica verbo-objeto del modelo local de
30B en modo `-p` no quedó demostrada. En sesión interactiva del propietario el
coordinador Go (al resetear su cuota) conserva su capacidad habitual; el
coordinador LM Studio es contingencia de chat/tareas ligeras, no una garantía.

## 2. Propuesta económica preparada (NO aplicada)

Archivo (fuera de Git):
`~/.local/state/factory-gateway/proposals/model-proposal-economico-rc8.json`

| Hash | Valor |
|---|---|
| `configHash` | `2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c` |
| `proposalHash` | `442e0600b4d6ea8fe15c9672e5cfb1c1d6ccf3f353f85103f2f6ee32d575512a` |

- `validate` OK (7 asignaciones, 4 favoritos con tier); `preview` con
  **«Asignaciones: cambios 0»** (las siete originales quedan byte a byte):
  solo cambios aditivos —proveedor `lmstudio` habilitado, su modelo `active`
  con `toolsVerified`, plantilla `economic` completada 7/7, preferencias
  `subscription+free` en agentes Claude, favoritos (LM Studio/Ember/
  DeepSeek Flash `economy`, DeepSeek V4 Pro `balanced`).
- GLM Flash y MiMo Flash **no** se inventaron: quedan pendientes de
  descubrimiento con clientes autorizados.
- Registro canónico verificado intacto tras el preview (LM Studio sigue
  `enabled=0`/`disabled`; solo OpenRouter/Ember habilitado).
- Aplicación (solo el propietario, terminal humana, con ambos hashes; si el
  estado canónico cambia, regenerar hashes con un nuevo preview):

```bash
python3 native/models.py import --state-dir ~/.local/state/factory-gateway \
  --file ~/.local/state/factory-gateway/proposals/model-proposal-economico-rc8.json \
  --apply --expect-hash 2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c \
  --expect-proposal-hash 442e0600b4d6ea8fe15c9672e5cfb1c1d6ccf3f353f85103f2f6ee32d575512a
```

  Reversión: `python3 native/models.py revert --state-dir ~/.local/state/factory-gateway --backup <respaldo creado>`.

## 3. Protección contra instancias obsoletas del gateway

- `factory-claude gateway start` guarda `gateway-config.json` (huella SHA-256
  no secreta de proveedores|modelos|upstreams efectivos + capacidades).
- Si ya hay un gateway en marcha: misma huella → reutiliza; huella distinta o
  ausente → **error** («en marcha con OTRA configuración… deténlo y arráncalo»),
  sin tocarlo. `gateway stop` elimina la huella.
- Con proveedores mixtos (OpenRouter+LM Studio) el `MODELS` por defecto incluye
  ambos modelos.
- Verificado: `test_rc8_gateway_config_fingerprint` (start/reuso/rechazo/
  stop/start-LM-Studio, huellas distintas).

## 4. Evidencia de aceptación ejecutada

Autorizado expresamente por el propietario e instalado en su cuenta real:

1. **Instalación:** `scripts/install-factory.sh` →
   `factory@factory-local 0.1.0-rc.8` (ámbito user) + enlace determinista
   `~/.local/bin/factory-claude`. Desde `/tmp`: `factory-claude config` resuelve
   el plugin del repositorio (una sola copia); `claude mcp list` registra los 9
   servidores MCP del plugin (7 node «Not checked» fuera de carpeta confiada;
   cargaron en sesión: el subagente leyó vía `factory-filesystem`).
2. **Activación:** proyecto sintético en Git bajo `/tmp`; activación económica
   con el comando del lanzador (gesto del propietario). La vía headless
   `-p "/factory:activate economic"` **no** activa: el hook del auditor emite
   `ask` (motivo literal recibido por el modelo) y el modo headless no puede
   aprobarlo — comportamiento correcto por diseño; la aprobación interactiva
   en la sesión del propietario queda como verificación suya (CR-1).
3. **Tarea simple en cliente real:** NO completada por el coordinador LM local
   (ver §1, CR-1e). Evidencia parcial positiva: selección automática del
   subagente `factory:implementer` y lectura MCP aceptada por el auditor en
   proyecto activo.
4. **Reapertura/recuperación:** VERIFICADO. Una segunda sesión del coordinador,
   sin herramientas, citó literalmente el contexto SessionStart:
   «ESTÁ ACTIVA la fábrica de software para este proyecto (raíz canónica
   /tmp/factory-acceptance-proj, perfil efectivo economic APLICADO)».
5. **Delegación local autorizada (copia aislada del estado):** snapshot
   perfecto (perfil `economic` aplicado 7/7; `architect` →
   `lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround`, motor claude) y una
   inferencia **liquidada** en el gateway (`{inputTokens:3913, outputTokens:2}`)
   con la credencial emitida por la delegación. La segunda reserva quedó
   `settled_unknown` y el adaptador **no** declaró éxito
   («consumo no reconciliable… resultado no declarado exitoso»). Resultado
   honesto: inferencia local ejecutada y liquidada una vez; finalización
   terminal del bucle SDK con el modelo local NO demostrada. Sin reintento
   sobre consumo ambiguo. Copia y gateway de copia eliminados al terminar.

**Limpieza:** proyecto sintético desactivado en el registro canónico y borrado;
el gateway canónico nunca arrancó durante la aceptación (sin
`gateway-config.json` canónico).

## 5. Verificación (comandos reales, salida real)

- `pytest native/test_pilot.py` → **76 passed** (74 + 2 nuevos RC8 §1/§3).
- `python3 -W error::ResourceWarning -m unittest native.test_pilot` → OK (76).
- `python3 scripts/provision-provider-secrets.test.py` → OK (8/8).
- `bash scripts/verify-factory.sh` → PASS (incluye self-test del instalador).
- `cd control-center && npm run verify` → PASS.
- `claude plugin validate --strict` → PASS (sobre el dist reconstruido).

## 6. Estado honesto

- Instalación ejecutada y reversible
  (`claude plugin uninstall factory@factory-local --keep-data` + retirar el
  enlace; el estado se conserva).
- Primer uso: en el proyecto, `factory-claude coordinator lmstudio .` para el
  coordinador local, o `claude` con el coordinador global, y
  `/factory:activate economic` con aprobación humana en la sesión.
- Pendiente del propietario: aplicar la propuesta económica (§2) por el canal
  humano con doble hash; observar la aprobación interactiva de activación
  (CR-1); descubrir GLM Flash/MiMo Flash con clientes autorizados.
- RC8 sigue siendo instalación operativa, **no** certificación integral; ASE
  continúa bloqueado. Sin RC9 ni nueva misión: desarrollo detenido para
  aceptación operativa del propietario.
