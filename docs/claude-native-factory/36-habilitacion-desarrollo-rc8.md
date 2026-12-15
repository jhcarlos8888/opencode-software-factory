# 36 — Habilitación efectiva de desarrollo RC8: permisos por intersección, edición real bajo bwrap y veredicto funcional

> Fecha: 2026-12-13 · Código: `8dde1f5` + `34f8d43` + `1931523` sobre `4e386e6` (RC8) ·
> Canónico intacto: `4108b88c1f36f8c4…` (verificado) · Evidencia:
> `~/.local/state/factory-gateway/live-use-quick-adaptive/` (600, SHA256SUMS) ·
> Sin RC9, sin ASE, sin certificación integral, sin modelos de pago.

## 1. Causas raíz (las tres señaladas por ChatGPT + dos descubiertas en vivo)

1. `delegate.mts` creaba SIEMPRE la sesión serve con
   `buildNativeReadOnlyPermissionRules()` (deny edit/write/patch).
2. `ledger.mts start_run` persistía `permissionProfile:"read-only"` fijo para
   todos, ignorando la asignación autoritativa (`workspace-write` en las 7).
3. `factory-claude start` activaba Claude pero no la ruta OpenCode delegada.
4. **Descubierta en vivo**: el serve confinado con bwrap nacía sin su perfil:
   la BD aprovisionada (credenciales) vive en el estado del host, no enlazada
   al sandbox, y las XDG_* del entorno apuntaban fuera del confinamiento →
   turnos vacíos (así murió el primer intento real: reserva `settled_unknown`,
   jamás liberada ni repetida).
5. **Descubierta en vivo**: enlazar la config del host en RO mata el serve al
   arrancar (`EROFS mkdir ~/.config/opencode/opencode`, sonda sin inferencia);
   y un único grant por proyecto no puede ser ro (Claude consultivo) y rw
   (edición OpenCode) a la vez. Además: editar exige grant rw; el ro jamás se
   convierte automáticamente en rw.

## 2. Correcciones

- **`resolveEffectivePermissionProfile`** (pura, en `opencode-permissions.ts`):
  intersección rol ∩ asignación ∩ naturaleza de la tarea ∩ autorización
  humana ∩ grant sandbox ∩ herramientas del serve. Consultivos
  (architect/reverse/reviewer/cloud-arbiter) y tester acotado → read-only;
  build/implementer solo editan con asignación `workspace-write` + tarea de
  escritura + autorización + grant rw bajo bwrap. `buildNativePermissionRules`
  por perfil: `workspace-write` permite edit/write/patch con las rutas
  sensibles denegadas **después** (last-match-wins) y sin
  shell/subagent/task/external_directory/lsp. `approval-required` en serve
  nativo = fail-closed read-only (sin canal de aprobación).
- **`start_run`** persiste el perfil efectivo por rol desde la asignación
  autoritativa (snapshot con `permissionProfile` recortado por rol +
  `assignmentPermissionProfile`).
- **Comprobación previa**: el grant se resuelve antes de los candidatos y, si
  la tarea exige edición sin capacidad efectiva, se bloquea **sin reserva ni
  inferencia** (fixture: grant ro → 0 reservas en BD; en vivo: architect con
  `requiresEdit` bloqueado en 0,1 s sin consumo). La ruta Claude, consultiva,
  bloquea igual.
- **`activeSandboxGrant(..., access)`**: selección del grant por el acceso
  que la ruta exige (ro y rw coexisten por proyecto; jamás upgrade).
- **Perfil dentro del sandbox**: XDG del ejecutor en la raíz efímera; BD del
  perfil aprovisionada por copia consistente `VACUUM INTO` (node:sqlite,
  WAL consistente); `opencode.json` del host **copiado** al HOME efímero
  (no enlazado RO). El estado administrativo jamás se enlaza.
- **Arranque diario**: `factory-claude start` exporta
  `FACTORY_NATIVE_OPENCODE_REAL=1`, presupuesto 60000 y timeout 300000
  (acotados, respetando lo fijado por el operador; desactivable con `=0`).
  Los grants rw siguen siendo un gesto humano expreso (CLI), por diseño.
- **`finish_run` distingue niveles**: acepta `objectiveStatus`
  (achieved/not-achieved/unknown) y `testsStatus` (passed/failed/unknown);
  declarar objetivo no conseguido o pruebas fallidas **impide** cerrar
  `succeeded`. El resultado funcional persiste en `summary_json`;
  `certification:"not-granted"` siempre.
- **P2 acotado**: `usage-tokens` ahora incluye `timings`
  (startup/session/inference/validation/total). Limitación honesta:
  `toolCalls` quedó `{}` en vivo (la forma de las partes del ejecutor no
  coincide con lo supuesto); tokens/caché/tiempos sí son auténticos.

## 3. Fixtures sin inferencia (primero) y suites

- Unitarias `opencode-permissions.test.ts`: **13/13** (intersección completa:
  consultivos recortados, tester sin edición, grant ro bloquea sin upgrade,
  sin autorización bloquea, tarea read degrada, reglas ww con sensibles deny
  tras los allow, ro total, approval-required→ro).
- Piloto nuevo: `test_effective_permissions_intersection_precheck` (snapshot
  por rol, bloqueos sin sesión, sesión ww registrada por el mock, grant ro en
  modo real con **0 reservas**, `finish_run` rechaza succeeded con objetivo
  fallido) y `test_opencode_sandboxed_serve_workspace_write` (serve confinado
  bwrap+rw con reglas ww, recibo de sandbox).
- Suites finales: pilot **88/88**, orchestration **675+22**, typecheck OK.
  Plugin reinstalado; hashes repo=caché (delegate `bb605fbe…`).

## 4. Adaptive real ✓ — objetivo funcional conseguido con edición efectiva

Sobre el clon (gateway real, bwrap, grants ro+rw humanos en el clon), proyecto
`tinycalc` con el defecto inicial reproducible (`unittest`: failures=1):

| Fase | Resultado | Consumo conocido |
|---|---|---|
| architect `requiresEdit` | **bloqueado en 0,1 s, sin consumo** (precheck) | — |
| architect (read) | succeeded (plan) | 2096/908 vía gateway |
| build (write) | **editó de verdad** el archivo autorizado | 4704 in / 290 out / 216 reasoning, caché 11868; startup 180 ms, sesión 15 ms, inferencia 8125 ms |
| harness `unittest` | **ran=2, failures=0** | proceso real separado |
| tester (test) | succeeded verificando la evidencia | 4080/296, caché 6760 |

Diff exacto aplicado por build (una línea):
`- return a - b  # BUG conocido: debería sumar` → `+ return a + b`
`finish_run`: `succeeded + objective=achieved + tests=passed` (certification
not-granted). `get_usage` reconciliado: real 10110/2012 (caché 26656) =
reservas settled, `open=0`. Comparado con doc 35: build pasó de consumir
20564/187140 caché sin editar a **4704/11868 editando en 9,2 s**.

## 5. Deep acotada (P3, condicionada cumplida): 5/7, sin certificación

Feature nueva (`sub`/`div` con `ValueError` en cero; fixture `test_sub_div.py`
que fallaba al inicio), equipo completo en orden
architect→reverse→build→implementer→tester→reviewer→cloud-arbiter:

- **5 succeeded**: architect (plan), reverse (riesgos), build (**implementó**
  sub/div; diff de 10 líneas verificado), implementer (verificó sin editar),
  tester (informe honesto contra la evidencia del harness). Todos con
  telemetría conocida por mensajes (caché leída 9820–23224 por turno;
  inferencia 3,2–13,9 s; arranques ~175 ms).
- **reviewer failed en 5 s**: `exit=2` del adaptador (el diagnóstico nuevo lo
  distingue del timeout de doc 34; la causa del exit=2 no se determina sin
  reejecutar, y estaba prohibido repetir el consumo). Sin reintento.
- **cloud-arbiter no ejecutado** (sin revisión no hay árbitro que no fabrique).
- `finish_run` cerró `failed` con `objective=not-achieved, tests=failed`
  según la evidencia del harness **en el momento de la corrida**
  (`ran=3, errors=1`); una re-ejecución local posterior del mismo harness da
  `ran=5, OK` — discrepancia no explicada del artefacto de medición en ese
  instante (posible caché de bytecode), que se reporta tal cual sin
  sobrescribir el registro de la ronda.
- `get_usage`: real 12172/3345 (caché 59060); settled 16689/3682 (incluye
  gateway); 2 reservas `settled_unknown` (90333) del intento del reviewer,
  conservadas, jamás liberadas. `open=0`.

## 6. Veredicto funcional

- **La fábrica ya desarrolla, no solo analiza**: una delegación build/implementer
  modifica código real dentro del proyecto, bajo bwrap rw, con permisos por
  intersección verificados antes de gastar, y el tester lo verifica contra un
  harness real. Eso quedó demostrado en dos rondas vivas (Adaptive §4 y Deep §5).
- **Pendiente real** (sin relajar controles): la ruta Claude del reviewer es
  inestable (stall pre-resultado en doc 34; exit=2 rápido ahora) — bloquea al
  árbitro y a cualquier certificación; las skills siguen sin cobertura viva
  evidenciada (0/16); el conteo `toolCalls` necesita la forma real de partes.
- **Uso diario**: `factory-claude start <proyecto>` ya habilita ambas rutas
  con topes; para delegar escritura hace falta el gesto humano del grant rw
  (`models.py sandbox-grant`), que es autorización, no configuración.
- **Certificación integral: no otorgada.** Sin RC9 ni ASE.

## 7. Comandos (resumen)

Typecheck, suites (88 + 675+22 + 13), fixtures nuevas, build del artefacto,
reinstalación del plugin con hashes, Adaptive real (run `87ff1dda…`), Deep
acotada (run `df8f6601…`) con harness `unittest` real en ambos, sondas locales
sin inferencia para el serve confinado. Canónico sin modificar; gateway del
clon detenido al cerrar.
