# 35 — Primer uso real: Quick ✓, Adaptive parcial honesto, Deep no ejecutada (RC8)

> Fecha: 2026-12-13 · Código: `43d1fd3` (P1/P2) sobre `1b4a33d` (RC8) ·
> Canónico intacto: `4108b88c1f36f8c4…` (verificado antes y después) ·
> Evidencia privada: `~/.local/state/factory-gateway/live-use-quick-adaptive/`
> (600, SHA256SUMS, sin secretos). Sin RC9, sin ASE, sin certificación integral.

## 1. Correcciones aplicadas antes del uso real (P1/P2, commit `43d1fd3`)

- **Checkpoint durable del adaptador Claude**: escribe el resultado terminal
  del SDK (atómico, 600) al recibirlo y tras validar; si el transporte muere
  después, el runtime recupera *ese* resultado sin reejecutar inferencia,
  reaplicando identidad/herramientas/consumo gateway (`adapter-checkpoint-recovered`).
  Test nuevo `test_adapter_checkpoint_recovery_after_transport_death` (copia
  aislada del runtime + gateway sintético con petición real liquidada).
  El stall de doc 34 fue *anterior* al resultado (última petición +67 s,
  muerte a los 301 s): el checkpoint **no** rescata ese caso.
- **Diagnóstico de transporte**: el error del subproceso conserva
  `exit/signal/killed/timeoutMs` y stderr acotado (antes: mensaje genérico).
- **Telemetría OpenCode endurecida**: agregado parcial por mensajes ya no es
  «conocido»; solo el total oficial de sesión rescata la completitud y manda
  sobre la suma; dedupe sin id por huella; overflow ⇒ desconocido (+5 tests).
- **`route_select` diagnóstico**: con `diagnostic=true` jamás crea reserva.

Resultados reales: pilot **86/86**, orchestration **676/676 + 22/22**,
telemetría **10/10**, `typecheck` OK. Plugin reinstalado
(uninstall+install) y verificado: hashes repo = caché
(delegate `d2585dda…`, adapter `deedf0ca…`, audit `0b1163cd…`, ledger `5c8126ce…`).

## 2. Quick real ✓ (clon del estado canónico, runtime instalado, gateway real)

Proyecto sintético nuevo `tinycalc` (bug conocido en `add()`). Un especialista:

- **architect** (Claude): `succeeded` en 6,8 s. Contingencia FAMR efectiva a
  `openrouter/meta/muse-ember-1.1:free` (las rutas Go-Claude constan
  `tools-not-verified`). Telemetría gateway conocida: **2240 in / 1460 out**.
  `HANDOFF-ARCHITECT-86032B63` emitido, observado y registrado por el runtime
  con identidad verificable. El análisis identificó el defecto exacto.

Método: clon del estado (el canónico jamás se escribió), gateway del launcher
sobre el clon, runtime de la caché instalada del plugin. Es el mismo camino de
delegación que carga una sesión interactiva; la TUI de `factory-claude start`
es dirigida por el operador y no es conducible desde este harness — quedó
validado todo su entorno (`doctor`, gateway, activación, delegación real).

## 3. Adaptive real: parcial honesto (3 turnos OK, objetivo de producto NO)

Cadena architect → build → tester sobre el mismo clon (run `e728fbec…`):

| Especialista | Resultado | Telemetría |
|---|---|---|
| architect | succeeded (plan correcto, 5,9 s) | conocida (gateway Ember) |
| build | turno succeeded (68,4 s) pero **sin herramienta de edición en su sesión OpenCode**: lo declaró y no tocó el archivo | conocida: 20564/1630, caché 187140 (`opencode/muse-ember-1.1-free`) |
| tester | succeeded (5,4 s): reportó `failures=1` contra la evidencia real del harness `unittest` (2 tests), sin afirmar éxito | conocida: 895/319, caché 6504 |

- `get_usage` consolidado: real 26850/2880 (caché 197600), reservas `settled`
  por el mismo importe (sin doble conteo), `open=0`, sin `settled_unknown` nuevos.
- `finish_run=succeeded` significa *turnos completados*; el **objetivo de
  producto no se logró** (`tinycalc.py` sigue con `a - b`). No se declara PASS
  del objetivo.
- Causa raíz (sin consumo adicional): el ejecutor OpenCode sirvió la sesión de
  build sin herramienta de edición pese a `permission_profile=workspace-write`.
  Es una limitación preexistente del ejecutor (el turno de build en docs 33/34
  tampoco evidenció edición efectiva), no una regresión de P1/P2. Corregirla
  exige su propia misión acotada sobre permisos/herramientas del ejecutor.

## 4. Deep: NO ejecutada

La condición fijada era «Deep solo si Quick/Adaptive funcionan». Adaptive no
logró su objetivo de producto (bloqueo conocido en build), y la regla vigente
prohíbe iniciar una ronda completa con un bloqueo conocido sin resolver.
Repetir la ronda de doc 34 sin resolver ese bloqueo (y con el reviewer sujeto
a stall pre-resultado que el checkpoint no rescata) solo consumiría. Queda
pendiente, no fallida por ejecución.

## 5. Autogestión Back — análisis solo local (LM Studio)

Sin transferencia externa: hechos estructurales verificados localmente
(Java 17/Spring Boot 3.2/Gradle, hexagonal: app-service, model, usecase,
utility, metrics, reactive-web, rest-consumer, sqlserver-db; **484 clases,
20 controladores, ~109 endpoints, solo 14 archivos de test**) y una única
inferencia local en `qwen3-coder-30b` (LM Studio en 127.0.0.1:1234; 287→900
tokens) sobre esos hechos — sin fragmentos de código, sin secretos.

Conclusiones del modelo local (a verificar leyendo código/ejecutando, no
aplicadas): riesgo crítico = cobertura de tests ínfima frente a ~109
endpoints; verificar desacoplamiento real dominio↔infraestructura
(interfaces/DTOs/mappers), uso efectivo de `metrics` (Micrometer) y JaCoCo
en el build. Nada de este análisis salió de la máquina.

## 6. Matriz de cobertura (evidencia real, sin forzar skills irrelevantes)

### Especialistas (7)

| Especialista | Hoy (clon real) | Histórico (docs 33/34) |
|---|---|---|
| architect | ✓ succeeded ×2 | ✓ |
| build | ◐ turno ✓, edición ✗ (sin herramienta) | ✓ turnos (edición no evidenciada) |
| reverse | — no ejercitado hoy | ✓ |
| implementer | — no ejercitado hoy | ✓ |
| tester | ✓ (informe honesto de fallo real) | ✓ |
| reviewer | — no ejercitado hoy | ✗ stall de transporte pre-resultado (doc 34) |
| cloud-arbiter | — no ejercitado hoy | queued sin veredicto (doc 34) |

### MCP (9): filesystem, planner, ledger, delegate, audit, router, context7, playwright, rea_lite

Hoy se operaron ledger/delegate/router (runtime) y filesystem en la ruta de
activación del clon; los 9/9 constan operados en la aceptación de doc 33.
Playwright: Chromium detectado por `doctor` (sin navegación hoy).

### Skills (16): continuous-workflow, dependency-audit, implementation-plan,
independent-review, java-build-quality, metric-collector, plan,
project-discovery, reverse-engineer-anything, security-audit, security-scan,
spring-boot-architecture, status, systematic-debugging, test-and-repair, workflow

Inventario presente y cargable; **ninguna skill invocada** en las delegaciones
en vivo de hoy (0/16 evidenciadas) — no se forzaron skills irrelevantes para
«cubrir» la matriz. Su cobertura real exige escenarios específicos seguros
(p. ej. `spring-boot-architecture`/`java-build-quality` sobre un proyecto Java
sintético con solo rutas gratuitas/locales).

## 7. Estado funcional y uso diario

- **Utilizable hoy, a diario**: `factory-claude start <proyecto>` abre la
  sesión con coordinador, gateway y plugin; las delegaciones de análisis
  (arquitecto), verificación (tester con harness real) y lectura funcionan con
  rutas gratuitas/suscripción y telemetría conocida de punta a punta.
- **No utilizable aún**: edición de código por build/implementer vía ejecutor
  OpenCode (sin herramienta de edición en sesión) — el coordinador puede
  editar en la sesión principal, pero la delegación especialista de escritura
  no es efectiva. Siguiente corrección acotada recomendada: herramientas/
  permisos del ejecutor OpenCode por perfil, con su test de edición real.
- **Certificación integral: no otorgada** (reviewer sin resultado en doc 34,
  árbitro sin veredicto; no se relaja ningún control para obtenerla).

## 8. Comandos ejecutados (resumen)

`build.py`, suites (86 + 676 + 22 + 10), `typecheck`, reinstalación del plugin
con verificación de hashes, `factory-claude doctor`, gateway start/stop sobre
clon, Quick (run `86032b63…`), Adaptive (run `e728fbec…`) con harness
`unittest` real, sondeo e inferencia **locales** LM Studio. Sin consumo de
pago, sin Use Balance, sin tocar la matriz ni el canónico.
