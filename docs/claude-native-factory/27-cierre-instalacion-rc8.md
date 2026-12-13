# Doc 27 — Cierre de instalación y aceptación del propietario (RC8)

**Fecha:** 2026-12-13 · **Versión:** `0.1.0-rc.8` · **Base:** `5a8400e` (RC7)
**No es una misión arquitectónica nueva:** correcciones P0 sobre RC7 para empezar a usar la fábrica de inmediato. Sin auditoría cloud nueva. ASE no iniciado (sigue bloqueado). Tras este cierre el desarrollo **se detiene** para la aceptación operativa del propietario.

## §1 Enlace global `factory-claude` (P0)

`scripts/factory-claude.sh` (y defensivamente `scripts/run-factory-gateway.sh`) resuelven ahora la cadena de symlinks de `BASH_SOURCE[0]` antes de derivar `SCRIPT_DIR`/`REPO_ROOT`; `--help` lee el script real resuelto.

Comprobado manualmente desde `/tmp` con un enlace en un `HOME` temporal: `config` muestra `plugin: <repo>/native/dist/factory` (antes: ruta derivada del enlace). Cubierto por `test_rc7_factory_claude_symlink_and_start`: `--help`, `config`, `doctor` y `project-status` vía el enlace desde un cwd ajeno, y `start` con un `claude` fixture en `PATH` que registra argumentos/entorno: el entorno completo llega (`REAL=1`, `BWRAP=1`, URL de gateway) y se carga **una sola** copia del plugin (instalada oficialmente si existe; si no, `--plugin-dir` al artefacto — nunca ambas).

## §2 Activación efectiva: separación del Auditor por proyecto (P0)

`decide()` de `auditor-hook.mts` y el emisor de recibos consultan ahora `projectStatus(cwd)`:

- **Proyecto activado:** clasificación plena e intacta (sin debilitar nada).
- **Proyecto no activado:** las herramientas ajenas devuelven `allow` aquí (decide el flujo de permisos nativo de Claude Code); las operaciones propias de la fábrica (`mcp__plugin_factory_*` y `mcp__rea__`, cuyos servidores configura/embala el plugin) conservan allow/ask/deny completos.
- **Mecanismo de activación:** `project-activation.mjs activate|deactivate` y `factory-claude activate|deactivate` → `ask` (aprobación humana) en cualquier estado; `status|resolve` → allow. Jamás Bash irrestricto (el resto de Bash en proyecto inactivo pasa al permiso nativo, no a una autorización de la fábrica).
- Error al resolver el estado ⇒ se trata como activado (fail-closed hacia el catálogo pleno).

Cubierto por `test_rc7_auditor_activation_gate` (inactivo: Write/Bash/WebFetch ajenos pasan; `create_task` propio sigue `ask`; `browser_run_code_unsafe` sigue deny; activar→ask; tras activar, catálogo pleno; tras desactivar, vuelve el paso ajeno) y por la suite histórica del Auditor, que ahora corre contra el repo activado en un estado temporal (`_auditor_activated_state`).

**Verificación en cliente real — intento único bloqueado por cuota del proveedor:** se ejecutó una vez `claude -p "/factory:activate economic" --plugin-dir <artefacto>` en un proyecto temporal con estado temporal. La API respondió `429 · OpenCode Go usage limit reached (weekly)` antes de que el comando pudiera ejecutarse (no se activó nada; verificado por `status`). No se activó Use Balance ni se repitió la solicitud. Queda por tanto **pendiente de la primera sesión interactiva del propietario** (con cuota disponible): el mecanismo está verificado a nivel de hook (ask sobre el comando exacto de `activate.md`, cuyo `allowed-tools` acota el Bash a `project-activation.mjs`) y de CLI, pero no se observó la aprobación humana en el cliente. Esta es una limitación real declarada, no un PASS.

Limitación adicional honesta: con el plugin instalado globalmente, sus MCP siguen cargando en proyectos inactivos (visibles como herramientas); la separación garantizada por hooks es de *gobierno* (Auditor/recibos), no de *carga*. Deshabilitar el plugin por proyecto queda como mecanismo oficial alternativo (`claude plugin disable factory@factory-local`, ámbito de usuario) cuando el propietario quiera ausencia total en un entorno.

## §3 Perfil operativo efectivo por proyecto

- Nombres unificados con `model_profiles`/`models.py`: `economic|balanced|premium|custom`. `quality` se acepta como alias de entrada y se normaliza a `premium` al guardar/leer (nunca se persiste `quality`).
- `applyProjectProfileAssignments()` (en `project-activation.mts`) superpone la plantilla `model_profiles[perfil].assignments` del proyecto **activado** sobre las asignaciones globales sin modificarlas: el motor efectivo se deriva del `harness` del proveedor registrado del modelo destino (`any` conserva el motor base); modelo destino no registrado ⇒ error fail-closed. Consumidores: `ledger.start_run` (snapshot inmutable con `projectProfile` y `projectProfileApplied`), `delegate.authoritativeModel`, `audit.rosterFromAssignments` y la vista `get_model_config` (campo `effectiveProjectProfile` + `effectiveModels` efectivos).
- Distinciones expuestas: **perfil seleccionado** (activación), **plantilla disponible** (`model_profiles`), **perfil aplicado** (`effectiveProfile.applied=true` solo si la plantilla tiene overrides; si no, meramente **declarativo** y así lo dice `SessionStart`/`/factory:status`), **preferencias globales** (`agent_assignments`/`router_agent_prefs`, intactas), **preferencias del proyecto** (la superposición anterior) y **modelo efectivo observado** (el del snapshot terminal de cada ejecución, como siempre).
- `test_rc7_effective_profile_two_projects`: dos repos Git con perfiles `economic` y `premium` (vía alias `quality`) resuelven `opencode-go/kimi-k3.1-pro` (opencode) y `anthropic/claude-sonnet-4-5` (claude) respectivamente; un tercero sin activar usa la global; la fila global no cambia; plantilla con modelo no registrado ⇒ `start_run` rechazado.

## §4 Procedimiento LM Studio corregido y ensayado

Errores corregidos (ver fe de erratas en el doc 26): `status:"active"`, ambos hashes en `import --apply`, token obligatorio del gateway, y política mixta `subscription+free` en lugar de `local-only` general. Procedimiento completo en el README («LM Studio local»): verificar tools con curl (una sola llamada local) → exportar/editar (proveedor habilitado, modelo activo con `toolsVerified` solo tras la verificación, `providerPolicy` por agente y perfil de evaluación `custom` con el modelo local para especialistas elegidos, sin tocar asignaciones globales) → preview → apply con `--expect-hash` **y** `--expect-proposal-hash` → gateway mixto vía `factory-claude gateway start` con `FACTORY_GATEWAY_PROVIDERS=openrouter,lmstudio` y `FACTORY_GATEWAY_MODELS` explícito → `revert` disponible.

Ensayo real en RC8 **sobre una copia** del estado canónico (canónico intacto, verificado después: `enabled=0`, `status=disabled`): preview con ambos hashes, apply transaccional OK con respaldo, lectura de vuelta conforme (proveedor activo, modelo `active` + `toolsVerified:true`, preferencia del arquitecto `subscription+free`, plantilla `custom` apuntando a LM Studio, asignación global del arquitecto intacta). Evidencia de herramientas del día: el sondeo directo a LM Studio devolvió `tool_calls` (`ping`) y usage real. La copia de ensayo se eliminó.

## §5 `claude` frente a `factory-claude start`

Documentado en el README con tabla comparativa. Claves: la sesión normal recupera activación/hooks/MCP (9 servidores: filesystem, planner, ledger, delegate, audit, router, context7, playwright, rea_lite) pero las variables de gateway/sandbox/delegación solo aplican si ya estaban exportadas antes de abrir Claude; `factory-claude start` fija ese entorno para el proceso, levanta el gateway y auto-activa el proyecto en el primer uso (perfil `FACTORY_ACTIVATION_PROFILE`, def. `balanced`), respetando una desactivación previa explícita. Nunca se cargan dos copias del plugin. Que LM Studio responda no certifica la fábrica (declarado en el README).

## §6 README y manual rápido

Corregidos: `/factory:audit` inexistente (ahora se explica el uso real vía MCP `audit_*` + `/factory:certify`), inventario de los 22 comandos por nombre y de las skills invocables `plan`/`status`/`workflow`, distinción terminal vs. dentro de Claude, `--keep-data` en desinstalación, ambos hashes de importación, sección «Manual rápido (10 pasos)» y comparativa `claude` vs `factory-claude start`. Añadida la fe de erratas al doc 26.

## Verificación ejecutada (resultados reales)

```text
python3 -m pytest native/test_pilot.py -q                                  # 74/74
python3 -W error::ResourceWarning -m unittest native.test_pilot            # 74/74 OK
python3 scripts/provision-provider-secrets.test.py                         # 8/8 OK
bash scripts/verify-factory.sh                                             # PASS
(cd control-center && npm run verify)                                      # PASS: orquestación 687 ✔ (incluye verify-factory: ×2 en total)
rm -rf native/dist && python3 native/build.py && claude plugin validate --strict   # PASS
```

Nuevos tests: `test_rc7_auditor_activation_gate`, `test_rc7_effective_profile_two_projects`, `test_rc7_factory_claude_symlink_and_start` (74 = 71 + 3).

## Limitaciones reales

- **CR-1 (declarada arriba):** `/factory:activate` en el cliente oficial no pudo observarse hasta la aprobación humana por el 429 semanal de OpenCode Go del propietario (un único intento; sin Use Balance; sin repetición). La garantía cubierta por tests es la decisión `ask` del Auditor sobre el comando exacto y el `allowed-tools` acotado de `activate.md`.
- En proyectos inactivos los MCP del plugin siguen cargados (separación de gobierno por hooks, no de carga).
- La superposición de perfil deriva el motor del `harness` registrado; proveedores `any` conservan el motor de la asignación base.
- Sin certificación integral; B/C bloqueados; ASE bloqueado. RC8 ≠ certificación. No se ejecutó otra auditoría cloud.

## Pendiente de autorización expresa del propietario (sin ejecutar)

1. Instalación persistente en la cuenta real (comando exacto en el mensaje de entrega).
2. Habilitación canónica de LM Studio por el procedimiento del README (ensayado solo sobre copia).

El desarrollo se detiene aquí para la aceptación operativa del propietario.
