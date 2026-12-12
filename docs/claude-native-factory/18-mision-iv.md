# Misión IV — Cierre de hallazgos, benchmark justo, rutas efectivas y primera auditoría real ejecutable

Estado: **núcleo operativo reforzado; certificación integral NO alcanzada; ASE sigue bloqueado.**
La ruta de auditoría Claude ahora ejecuta de verdad contra el gateway (antes moría en silencio),
pero la auditoría Quick no completa: el hunter del único proveedor elegible (OpenRouter Ember
gratuito) trunca su salida JSON estructurada en dos intentos consecutivos. El certificador
responde `BLOQUEADO` con criterios explícitos. Nada de lo siguiente declara certificación.

## §1 Cierre de hallazgos de la auditoría independiente

### §1.1 REA-lite: adaptador MCP ligero propio (`native/runtime/rea-lite.mts`)
Servidor MCP stdio propio sobre la CLI oficial `rea`, con 5 herramientas **estáticas** y de
descubrimiento — nunca los 170 esquemas del MCP completo (~488.671 tokens medidos en Misión III):

| Herramienta | Comando CLI | Naturaleza |
|---|---|---|
| `rea_capabilities` | `rea capabilities --format json` (filtrado por `query`, ≤100) | descubrimiento |
| `rea_analyze_javascript` | `analyze-javascript-application` | estático, no ejecuta el artefacto |
| `rea_inspect_artifact` | `inspect-artifact` | estático |
| `rea_analyze_overview` | `analyze` | estático |
| `rea_inspect_binary_layout` | `inspect-binary-layout` | estático, sin ejecutar el objeto |

Propiedades verificadas por test de protocolo real (`test_rea_lite_adapter_and_playwright_launcher`):
rutas canónicas confinadas a la raíz del proyecto (`FACTORY_REA_PROJECT_ROOT` o cwd), rechazo de
rutas sensibles (`.env`, secretos, claves) y de escapes fuera del proyecto, `execFile` sin shell,
timeout por llamada (def. 120 s, configurable), tope de salida 1 MB con marca `truncated`,
cancelación por `notifications/cancelled`, y **evidencia** por llamada (`evidenceId` sha256 de
comando+argumentos relativos+salida, exitCode, duración). El análisis **dinámico queda fuera de
lite** a propósito: sigue en el REA completo/CLI bajo clase `ask` del Auditor. Servidor registrado
como `rea_lite` en `native/plugin/.mcp.json` (con `GHIDRA_INSTALL_DIR`/`JAVA_HOME` del operador)
y herramientas expuestas solo a `architect` y `reverse`. Nota: `rea capabilities` (CLI) lista
18 operaciones core, no las 170 del MCP — el filtro opera sobre esa lista real.

### §1.2 Validación de argumentos y alcance en el Auditor (`auditor-hook.mts`)
El hook ya no clasifica MCP externos solo por nombre: valida argumentos antes de permitir:
- **Context7**: longitudes (query ≤500, ids ≤300) y rechazo de patrones de secreto
  (`sk-…`, `fgw_…`, `Bearer`, `api_key=`, etc.) — las credenciales jamás salen a servicios externos.
- **Playwright**: `browser_navigate` solo `http/https/about` y sin credenciales incrustadas en la
  URL; `browser_file_upload` rutas dentro del proyecto y no sensibles; `browser_take_screenshot`
  filename relativo dentro del proyecto con extensión `png/jpg/jpeg`; `browser_evaluate` ≤20.000.
- **REA-lite**: `input_path` dentro del proyecto y no sensible.
- **REA completo**: todo argumento con pinta de ruta (`path/file/dir/input/target/artifact`) debe
  estar dentro del proyecto — el caso sintético del "señuelo fuera del proyecto" ahora se deniega.
- **Sandbox**: `/etc` ya no se enlaza entero; solo `resolv.conf` (canónico), `/etc/ssl` y `/etc/hosts`
  sobre un tmpfs mínimo — lo imprescindible para DNS/TLS del hijo.

Tests: casos decoy añadidos a `test_auditor_hook` (REA fuera del proyecto, secreto en consulta
Context7 construido por concatenación para no dejar literal escaneable, `file://`, credenciales en
URL, upload/screenshot fuera del alcance, REA-lite inválido) y ajuste explícito del caso previo
que permitía `input_path=/tmp/x` (ahora denegado por diseño).

### §1.3 Playwright portable sin descargas (`native/runtime/playwright-launch.mts`)
El plugin ya no fija versión ni ruta de caché: un lanzador propio detecta Chromium compatible en
orden — `FACTORY_PLAYWRIGHT_EXECUTABLE` (si está fijado y no existe: error fail-closed) → caché de
Playwright (`chromium-*/chrome-linux64/chrome`, luego `headless_shell`, el más reciente) → rutas
del sistema (`/usr/bin/chromium*`, `google-chrome*`) — y ejecuta el MCP fijado
`@playwright/mcp@0.0.78 --headless --isolated --executable-path <detectado>`. **Jamás descarga**:
sin Chromium imprime la acción exacta del operador y sale con código 2.
`FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN=1` imprime `{executable, pinned}` (lo usan doctor y tests).

### §1.4 Despacho Context7 al hijo delegado — RESUELTO
La sonda SDK sintética (misma config que el adaptador, fuera del sandbox) despachó
`mcp__context7__resolve-library-id` a la primera (variante A = opciones actuales): el contrato
SDK era correcto; el fallo era del entorno sandbox. Tras la Fase I (sandbox `/etc` mínimo,
`permissionMode: default`), la delegación real en sandbox a `architect` despachó Context7 con
resultado real (`/reactjs/react.dev`, `toolsUsed` incluye la herramienta MCP) vía FAMR.
Playwright/REA-lite no se adjuntan al hijo sandbox (sin binds de navegador/runtime): su ruta
certificada sigue siendo coordinador/subagentes del plugin.

## §2 Modos adaptativos y benchmark justo

`plan_task` acepta `mode: quick|adaptive|deep` y devuelve `mode` + `derivedMode`:
sin modo explícito se deriva (tier≥4 o profundidad `deep` → Deep; profundidad `quick` o tier≤1 →
Quick; resto → Adaptive). Quick aplicado reduce el roster al primer especialista (tier 1);
Deep al equipo completo (tier 4). Sin `mode`, el comportamiento previo queda intacto.

**Benchmark mismo-cliente** (ambos brazos vía delegación SDK→gateway FAMR, mismo modelo,
scoring idéntico: extraer el último bloque Python, escribirlo y ejecutar los unit tests del
fixture; `implementer` read-only actúa como proponente y la sesión puntúa el código):

| Ronda | Directo (1 delegación) | Adaptativo (planner→roster) |
|---|---|---|
| 1 | 3/4 · med. 5,9 s · 4 inv · 11.099 in / 5.183 out | 2/4 · med. 9,1 s · 8 inv · 6.408 in / 4.232 out* |
| 2 | 3/4 · med. 5,9 s · 4 inv · 8.572 in / 3.892 out | 3/4 · med. 6,4 s · 8 inv · 12.627 in / 4.898 out |

\* La ronda 1 adaptativa infra-cuenta tokens de pasos con error de reconciliación.
Errores de reconciliación (`settled_unknown` intermitente del proveedor gratuito: p. ej. una
petición auxiliar `client-cancelled`) cuentan como **fallo del brazo**, nunca como éxito.
Conclusión honesta: con entregas pequeñas el directo empata en aciertos con ~la mitad de
invocaciones y tokens; el adaptativo no mostró ventaja en esta muestra (n=4 tareas ×2 rondas)
y cuesta el doble de invocaciones. La hibridación por `settled` parciales del adaptativo en la
ronda 1 también se registró tal cual.

## §3 Configuración efectiva de modelos (`models.py routes` + perfiles)

Nuevo comando humano de solo lectura `models.py routes --state-dir …`: matriz por especialista
que cruza las **cuatro capas** — (1) asignación canónica, (2) preferencia runtime, (3) perfiles
guardados que lo asignan, (4) estado en el registro FAMR (proveedor `enabled` / modelo `active`).
Hecho verificable clave: las asignaciones canónicas (`glm-5.3` ×3 Claude;
`opencode-go/deepseek-v4.1-flash` ×4 OpenCode) **no tienen fila en el registro FAMR**; la ruta
ejecutable hoy vía gateway es la preferencia runtime → `openrouter/meta/muse-ember-1.1:free`
(proveedor enabled, modelo active). Asignación ≠ habilitación.

Perfiles en el estado canónico (import humano con preview/hash, sin aplicar ninguno):
- `economic`: Ember gratuito (evaluación; implementer excluido) — sin cambios.
- `balanced` (**nuevo**): reproduce las asignaciones canónicas vigentes.
- `premium` (**nuevo, preparado y NO habilitado**): `opencode-go/deepseek-v4-pro` para
  build/implementer/reverse (ids del catálogo declarado). Esos modelos no están registrados
  enabled/active ni se habilita pago alguno: aplicarlos exige verificar plan/cuota Go por el
  operador, registrarlos con eligibility y aplicar el perfil por CLI humana.

## §4 Contingencia LM Studio (preparada, servidor apagado)

Registro FAMR: proveedor `lmstudio` (local, `local:lmstudio-127-0-0-1-1234`, **disabled**) y modelo
`lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround` (**disabled**, capabilities pendientes de
sondeo). El servidor local está apagado (puerto 1234: conexión rechazada) y el daemon no arranca
en headless: **acción exacta del operador**: abrir LM Studio → cargar el GGUF →
Local Server → *Start Server* (1234) → verificar con `factory-claude doctor` → solo entonces
habilitar el proveedor por CLI humana. Sonda lista en `/tmp/mission4/lmstudio_probe.py`
(identidad/stream/tools; hoy registra `URLError Connection refused`, rc 2, sin reintentos).
`doctor` muestra en directo el estado de Playwright (detectado/ausente) y LM Studio, sin inferencia.

## §5 Auditoría real: por fin ejecutable; certificación, bloqueada explícitamente

La ruta `audit_run_real` Claude moría antes de inferir por cuatro defectos reales, ahora
corregidos (con tests previos en verde, 5/5 de auditoría):

1. **FK `execution_runs.thread_id`**: la identidad gateway de auditoría se creaba sin `work_thread`
   previo y nacía muerta en silencio (`ready=false`). Ahora se crea el hilo primero.
2. **Ruta del adaptador**: el banner del bundle reescribe `import.meta.url` (shim de validadores),
   así que `./claude-adapter.mjs` relativo apuntaba a un archivo inexistente. Ahora se resuelve
   desde `argv[1]`.
3. **Bind del ejecutable Claude**: se enlazaba `~/.local/bin` (symlink colgante en el sandbox);
   ahora se enlaza el directorio **real** del ejecutable y su ruta real (paridad con el delegador).
4. **Raíz ejecutora compartida**: las invocaciones paralelas compartían raíz/env-file y la primera
   limpieza destruía a las demás. Ahora raíz única por invocación. Además el poll de cancelación
   ya no aborta ante errores transitorios de lectura, y el adaptador incluye `errors`/`result`
   del SDK en su mensaje (diagnóstico sin secretos); `FACTORY_AUDIT_DEBUG_LOG` opcional persiste
   solo la clase de error por invocación.

**Ejecución real Quick** sobre fixture sintético vulnerable (SQL concatenado + `eval`, en estado
temporal con gateway y sandbox bwrap): fases 1–6 completas, validadores oficiales `pass`,
presupuesto dentro del tope (20.298/600.000 en el último intento; 9/9 reservas `settled`).
**No completa**: la unidad de cobertura queda `planned` porque la salida estructurada del hunter
de Ember llega **malformada/truncada** y el motor la descarta sin reparar (por diseño); en el
intento anterior además una petición auxiliar `client-cancelled` dejó un turno en
`settled_unknown`. Sin hallazgo confirmado no hay fingerprint: la remediación por sesión y el
certificador no son alcanzables. `evaluate_certification` → **`BLOQUEADO`**
(`identidad_invocaciones`: 0 invocaciones con éxito total registrado;
`estado_terminal_completo`: run `incomplete`). ASE permanece bloqueado; la certificación
integral (criterios B multiprooveedor y C auditoría-remediación) **no** se declara.

## §6 Primera versión operativa vía launcher (E2E en HOME aislado)

Con `HOME` temporal: `init` → `doctor` (líneas Playwright/LM Studio correctas para ese HOME;
sin inferencia) → `gateway start/config/recover/stop` → marketplace `factory-local` añadido e
`factory@factory-local` instalado y `enabled` → `start` lanza Claude con `--plugin-dir` (smoke
sin TTY: el binario arranca sin error de configuración) → `update` reconstruye y valida estricto
×2 → `rollback` restaura el artefacto previo validado. El árbol git queda limpio salvo los
untracked preexistentes preservados.

## §7 Verificación y pendientes

- Suite `native/test_pilot.py` completa sobre el HEAD de Misión IV: **57/57 OK** (63,6 s);
  `scripts/provision-provider-secrets.test.py`: **8/8 OK**; `npm run verify` (control-center): **PASS**.
- `claude plugin validate --strict` sobre plugin y marketplace: OK (también dentro de update/rollback).
- Secretos: escaneo del diff sin valores reales (único patrón sintético construido por concatenación).
- Estado canónico solo mutado por canales humanos: perfiles (§3) y registro LM Studio (§4), con
  respaldos automáticos de `models.py` y hashes de preview/apply registrados en la sesión.

Pendiente/bloqueado explícito: (a) certificación integral y ASE; (b) segundo proveedor elegible
(Groq sigue deshabilitado por TPM/herramientas; NVIDIA solo evaluación); (c) auditoría completa
depende de que el hunter emita JSON válido — con Ember gratuito truncó dos veces; (d) LM Studio
exige la acción GUI del operador; (e) perfil `premium` sin habilitar; (f) Playwright/REA-lite en
hijos sandbox sin binds (ruta certificada: coordinador/subagentes).
