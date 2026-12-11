# Fase 6 — Modelos y perfiles multiproveedor

Estado: **funcional** (2026-12-11, incremento 0.11) y documentado contra Claude Code 2.1.345. Sin cambios de configuración global: `~/.claude/settings.json` no se toca, los alias existentes se conservan.

## Mecanismo funcional (implementado)

- **`profiles.json`**: archivo editable **solo por el usuario** (nunca por el modelo), sin secretos, ubicado junto al estado aislado (`dirname(FACTORY_STATE_DIR)/profiles.json`, p. ej. `~/.claude/plugins/data/<plugin>/profiles.json`). Reversible: borrar el archivo restaura los valores por defecto (`opencode-go` activo, `anthropic` deshabilitado).
- **Efecto real verificado**: `delegate_status` reporta perfil activo, motor auxiliar efectivo y disponibilidad; `run_delegation` se **bloquea** con el perfil `anthropic` (auxEngine `disabled`) incluso con los flags de ejecución activos — prueba negativa verde.
- **Selección efectiva**: interfaz y modelo de sesión = `/model` del usuario (nativo, intacto); motor auxiliar = `profile.auxEngine`; modelos por especialista = asignaciones autoritativas de la BD aislada (`agent_assignments`), que el adaptador valida contra argumentos del modelo.
- **Sin credenciales versionadas** y sin `--auto` ni flags generales de aprobación.
- Advertencia conocida documentada: ventana de contexto no reconocida para `deepseek-v4.1-flash` en el gateway propio (aviso no bloqueante observado en sondas reales).

## Estado real de la configuración del usuario (no modificar)

- Asignaciones actuales del gateway propio: `opus → glm-5.3`, `sonnet → deepseek-v4-pro`, `haiku → deepseek-v4.1-flash`.
- OpenCode Go: `opencode-go/kimi-k3.1-pro` (build, cloud-arbiter), GLM-5.3-Flash (implementer, tester), DeepSeek V4.1 Flash (architect, reverse, reviewer) — registradas en `agent_assignments` de la BD, fuente autoritativa que ya consume el adaptador `delegate`.
- Compatibilidad OpenCode Go: intacta (módulos `opencode-*.ts` reutilizados; ninguna llamada real ejecutada en el piloto).

## Mecanismos verificados en 2.1.345 (documentación oficial + observación real)

- Selección: `/model <alias|nombre>` (persiste en settings del usuario — **no lo automatizamos**), `--model` por invocación, `ANTHROPIC_MODEL`, `model` en settings. Precedencia verificada: `/model` > `--model` > env > settings.
- Restricción: `availableModels`, `enforceAvailableModels`, `deniedModels`, `availableModelsMatch`, `modelPicker` (esquema en settings-reference). Reservado para cuando el usuario decida restringir sesiones de fábrica.
- Gateways: `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` (Bearer) o `ANTHROPIC_API_KEY` (x-api-key); bloque `env` en settings; nunca credenciales en archivos versionados. `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` para descubrimiento.
- Auto Mode no está limitado por proveedor según la documentación; sí lo están Remote Control y dictado (requieren identidad claude.ai).
- **Limitación observada en sondas reales**: el gateway propio emite `[claude-code:unrecognized_model]` para `deepseek-v4.1-flash` — Claude Code asume ventana de 1M tokens por defecto. No bloqueante; si la ventana real difiere, documentar con el mecanismo oficial de corrección de ventana (`model-config#correct-the-window`). Registrarlo como fricción conocida del perfil actual.
- La selección de modelo es independiente del harness y del proveedor: un cambio de proveedor usa su conexión/credencial correspondiente; jamás un mezcla de catálogos entre motores (regla de `docs/multi-engine/01`).

## Perfiles (diseño, sin aplicar cambios)

| Perfil | Uso | Conexión |
|---|---|---|
| OpenCode Go (actual) | Motor auxiliar vía adaptador `delegate`; modelos por asignación autoritativa | Credencial existente del usuario, sin tocar |
| Gateway propio (actual, Claude Code) | Interfaz principal; alias opus/sonnet/haiku ya mapeados | `ANTHROPIC_BASE_URL` + token ya configurados por el usuario |
| Anthropic directo | Reservado; requiere autorización de presupuesto | Credencial del usuario, nunca versionada |

## Reglas

- No se construye un gateway multiproveedor: los perfiles separados resuelven el problema.
- No se cambian modelos ni credenciales desde el plugin ni desde tareas ordinarias.
- Clave APMix expuesta: pendiente de rotación según `docs/multi-engine/05` (acción del usuario, no del agente).
- Ninguna herramienta nativa actual permite al modelo cambiar de proveedor por sí mismo: correcto así.
