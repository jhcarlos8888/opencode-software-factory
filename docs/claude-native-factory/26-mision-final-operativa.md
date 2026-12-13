# Doc 26 — Misión final operativa (RC7): instalación fácil, activación persistente y LM Studio

**Fecha:** 2026-12-13 · **Versión:** `0.1.0-rc.7` (operativa, **no** certificación integral) · **Base:** `a1ca245` (cierre técnico RC6, doc 25)

## Objetivo

Que el propietario pueda usar la fábrica desde Claude Code en cualquier proyecto con el gesto mínimo: instalar una vez (`scripts/install-factory.sh`), abrir el proyecto (`cd proyecto && claude`) y activar con `/factory:activate`, con recuperación automática en sesiones posteriores, asistente guiado `/factory:setup`, LM Studio local como contingencia sin coste, y un README de usuario definitivo.

## Matriz objetivo vs. real

| Objetivo | Estado real en RC7 | Evidencia |
| --- | --- | --- |
| Instalación de usuario idempotente y reversible con mecanismos oficiales | ✅ Implementado y verificado en `HOME` aislado; **no** ejecutado en la cuenta real (requiere aprobación expresa) | `scripts/install-factory.sh` (`--dry-run` no escribe; `--skip-plugin`; respaldo previo vía `factory-claude update`); test `test_mission_final_installer` (dry-run, enlace `~/.local/bin`, idempotencia, marketplace+plugin oficiales y uninstall en HOME aislado) |
| Activación persistente por proyecto con identidad canónica | ✅ | Tabla `factory_project_activations` en la SQLite canónica; raíz vía `git rev-parse --show-toplevel`/`--git-common-dir` (subdirs y worktrees comparten raíz); proyectos sin Git por ruta propia; CLI `project-activation.mts` (activate/deactivate/status/resolve) |
| Recuperación automática al abrir sesión | ✅ | Hook `SessionStart` (`session-start.mts`): contexto breve si activo; **silencio y rc=0** si inactivo, payload basura o fallo (fail-open deliberado). Sin `UserPromptSubmit` (coste por prompt injustificado) |
| Asistente guiado sin aplicar cambios por conversación | ✅ | `/factory:setup` prepara y entrega comandos humanos exactos; `/factory:activate` en modo recorrido A–G. Cambios de proveedor/modelo solo por `models.py` (export→import `--apply --expect-hash`) |
| Estado único plugin↔canónico | ✅ | `state-dir.mts`: el default del plugin (`${CLAUDE_PLUGIN_DATA}/ledger-state`) se remapea a `~/.local/state/factory-gateway` **solo si el canónico existe**; directorios explícitos jamás; sin env se conserva el throw requerido. Test `test_mission_final_state_remap` |
| LM Studio local sin clave, loopback-only | ✅ Probado sobre **copia aislada**; canónico intacto y deshabilitado | Guard loopback en gateway y lanzador (upstream no-loopback descarta el proveedor); sin cabecera de auth inventada; ID desnudo upstream. Test `test_mission_final_lmstudio_gateway` (stub) + prueba real aislada (§LM Studio abajo) |
| README definitivo de usuario | ✅ | `README.md` reescrito (instalación, activación, wizard, uso diario, comandos, FAMR/créditos, LM Studio, auditoría, seguridad, diagnóstico, verificación, limitaciones y aprobaciones pendientes); `native/README.md` y `native/plugin/README.md` sincronizados (rc.7, 22 comandos, 71/71) |
| Portabilidad del `.mcp.json` | ✅ | Retiradas `JAVA_HOME`/`GHIDRA_INSTALL_DIR` con rutas absolutas de un computador (REA-lite resuelve por entorno/PATH); aserción en `test_inventory` |
| Certificación integral / ASE | ❌ **No alcanzada; ASE bloqueado** | RC7 es versión operativa. B y C siguen bloqueados (doc 24/25); el consumo histórico ambiguo de la Misión IX bloquea permanentemente esa corrida |

## LM Studio: hechos observados (una sola corrida de sondeo)

- Identidad: el servidor sirve el ID desnudo del modelo cargado.
- Stream: correcto; `usage` solo si se pide `include_usage` (el gateway ya lo envía).
- Herramientas: soportadas (verificado vía gateway en copia aislada: `tool_use` con argumentos parseados).
- Modo JSON estricto OpenAI (`response_format`): HTTP 400 en ese servidor. El gateway **nunca** envía `response_format`, así que no bloquea la delegación. Registrado como `sondeo-parcial` en lo declarativo, completo en lo que el gateway necesita.
- Vía gateway (copia aislada del estado, nunca el canónico): non-stream con usage {15,2} liquidado, stream liquidado, tools OK. Primeros intentos rechazados correctamente por `policy-excluded-kind` (preferencias `free-only` del canónico) y `tools-not-verified` (elegibilidad sin `toolsVerified`), lo que confirma que los gates funcionan; la habilitación es un paso humano.

## Decisiones

- **Activación declarativa no sensible** en la misma SQLite: perfiles y raíz únicamente; `active=0` conserva fila y perfil (desactivar ≠ borrar).
- **Fail-open solo donde no bloquea seguridad**: `SessionStart` jamás impide abrir Claude; PreToolUse sigue fail-closed.
- **Wizard ≠ autoridad**: ningún comando conversacional aplica modelos/proveedores; el canal humano transaccional es el único que muta el registro.
- **Sin clave falsa para loopback**: la excepción LM Studio es explícita, acotada a loopback y sin inventar credenciales ni telemetría.
- **Bowser/bwrap**: `factory-claude.sh` usa `FACTORY_SANDBOX_BWRAP=1` por defecto en start/activate/deactivate/project-status/install (la sandbox sigue siendo obligatoria en ruta real).

## Verificación ejecutada (resultados reales)

```text
python3 -m pytest native/test_pilot.py -q                                  # 71/71
python3 -W error::ResourceWarning -m unittest native.test_pilot            # 71/71 OK
python3 -W error::ResourceWarning -m pytest native/test_pilot.py -q        # 71/71, 0 warnings
python3 scripts/provision-provider-secrets.test.py                         # 8/8 OK
bash scripts/verify-factory.sh                                             # PASS (standalone)
(cd control-center && npm run verify)                                      # PASS: orquestación 687 ✔, tipos, estricto ×2 (standalone + dentro de verify)
claude plugin validate --strict                                            # PASS (artefacto, HOME aislado)
Escaneo de secretos sobre el diff vs a1ca245                               # sin secretos; solo se retiraron rutas /home/... de .mcp.json
```

Nuevos tests de la misión: `test_mission_final_project_activation`, `test_mission_final_state_remap`, `test_mission_final_lmstudio_gateway`, `test_mission_final_installer` (4) sobre la base 67 → **71**.

Nota de higiene de artefacto: el builder superpone sin borrar; al retirar el comando duplicado `status.md` (absorbido por la skill `status`) fue necesario reconstruir limpio (`rm -rf native/dist && python3 native/build.py`). El artefacto final contiene 22 comandos y ninguna copia rancia.

## Pendiente de aprobación expresa del propietario (no ejecutado)

1. **Instalación persistente en la cuenta real**: `scripts/install-factory.sh` (marketplace oficial + `factory@factory-local` + enlace en `~/.local/bin`). Verificada solo en `HOME` aislado.
2. **Habilitación canónica de LM Studio**: proveedor `lmstudio` (`enabled: true`, kind `local`), modelo `lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround` (`status: enabled`, capabilities tools/streaming, `eligibility.toolsVerified: true` tras verificación real) y `agentPrefs.providerPolicy: local-only` (o `subscription+free`) en los especialistas elegidos — todo vía `models.py` export → import `--apply --expect-hash`, con el servidor LM Studio arrancado. El estado canónico actual permanece: proveedor deshabilitado, modelo `disabled`, elegibilidad solo `priceVerifiedAt`, preferencias `free-only`; asignaciones originales intactas (arquitecto/revisor/árbitro-cloud en Claude `glm-5.3`; resto en `opencode-go` `deepseek-v4.1-flash`, según el estado del propietario).

## Riesgos y límites honestos

- RC7 **no** es certificación integral: B y C bloqueados, ASE bloqueado, y el desarrollo se detiene para la aceptación operativa del propietario.
- La activación no cambia asignaciones ni habilita proveedores por diseño: quien espere que `/factory:activate` «active» un proveedor se encontrará con el wizard preparando el comando humano exacto.
- El hook `SessionStart` es fail-open: si el runtime del plugin no carga, Claude abre sin aviso de fábrica (se detecta con `/factory:doctor`/`status`).
- Queda registrada, sin reproducir tras decenas de corridas, la aserción intermitente `ERR_ASSERTION 3≠2` de orquestación bajo carga (doc 24/25): transitorio no reproducido, sin debilitar aserciones; vigilar en aceptación.
- En el repo quedan artefactos ajenos a esta misión sin versionar (`.playwright-mcp/`, dos PNG con fecha 2026-11-27): no se tocaron ni se incluyen.

## Fe de erratas (cierre RC8, 2026-12-13)

Las instrucciones de LM Studio de este documento y del README de RC7 contenían errores, corregidos en el README de RC8 (sección «LM Studio local») y ensayados sobre una copia del estado:

1. El estado correcto del modelo es `"status": "active"` (la BD solo admite `active|cooldown|disabled`), no `"enabled"`.
2. La importación exige **ambos** hashes: `--apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>`.
3. El gateway exige `FACTORY_GATEWAY_TOKEN` (fail-closed); el camino corto es `factory-claude gateway start`, que lo lee de `$STATE/gateway-token`.
4. `local-only` excluye proveedores cloud y no debe proponerse como política general de contingencia mixta: para mixto OpenRouter+LM Studio corresponde `subscription+free` (incluye `local`), y la evaluación por proyecto se apoya en la plantilla del perfil `custom` sin tocar asignaciones globales.
5. `/factory:audit` no existe en el inventario (22 comandos); la auditoría se ejecuta con las herramientas MCP `audit_*` y la certificación con `/factory:certify`.

El procedimiento corregido completo está en el README de RC8 y su ensayo (preview + apply con ambos hashes sobre copia, respaldo y revert disponibles, asignación global intacta) quedó registrado en el doc 27. El estado canónico real no se modificó.
