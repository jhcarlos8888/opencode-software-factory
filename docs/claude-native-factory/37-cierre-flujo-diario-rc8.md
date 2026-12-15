# 37 — Cierre del flujo de uso diario RC8: raíz del reviewer (petición auxiliar de título), harness reproducible, `toolCalls` v2 y Deep final 7/7

> Fecha: 2026-12-15 · Código: `e974546` + `c0fb1de` sobre `99d1d3f` (RC8) ·
> Canónico intacto: `4108b88c1f36f8c4…` (verificado tras cada cierre) ·
> Clon de trabajo: `/tmp/factory-live-quick/` (estado aislado, gateway propio) ·
> Sin RC9, sin ASE, sin certificación integral (`certification:"not-granted"` en
> todos los cierres), sin modelos de pago (Ember free / LM Studio local).

## 1. Causa raíz del reviewer inestable (P0) — demostrada, no hipotética

El adaptador Claude reportaba `exit=2` sin texto (doc 36) y las delegaciones
Claude a veces terminaban en «consumo no reconciliable» pese a resultado del
SDK (revisor aislado, run `dc50fd14…`). Diagnóstico sin inferencia externa:

1. **El error del adaptador se perdía.** El adaptador escribe `{error,code}`
   por stdout y sale 2; `claude-subprocess.mts` descartaba stdout en la rama
   de error. Corregido: el error de delegación conserva `adapterCode=` y el
   mensaje acotado (+ stderr del adaptador, que ahora también lo emite).
   Fixture: `test_adapter_error_diagnostic_surfaces_code_and_message`.
2. **Petición auxiliar de título de sesión.** Huella sintética contra gateway
   local con upstream simulado (fixture de diagnóstico, cero gasto): el CLI
   del SDK emite en paralelo, junto al primer turno, una segunda petición
   Messages cuyo system es «You are naming a coding session…» (3159 caracteres,
   `tools:0`, mensaje `<tools-used-before-summary>…`): la generación del
   título cosmético de la sesión. Si esa petición no ha respondido cuando el
   turno principal termina, el CLI la aborta → el gateway la registra
   `client-cancelled` → reserva `settled_unknown` → la reconciliación
   (estricta por diseño) rechaza toda la delegación aunque el resultado sea
   auténtico. Con el upstream simulado retrasando solo esa petición se
   reprodujo el fallo exacto en local. Esto explica los tres modos históricos
   (stall pre-resultado del doc 34 = auxiliar nunca respondida ocupando el
   turno; `exit=2` rápido del doc 36; éxito del SDK sin reconciliación).
3. **Corrección mínima:** `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` en el entorno
   del hijo del SDK (`sdkChildEnv`, mismo patrón que `ENABLE_TOOL_SEARCH`),
   solo para sesiones delegadas headless; el coordinador interactivo no se
   toca. Regresión permanente `test_claude_delegate_no_title_aux_request`:
   upstream sintético que retrasa 8 s cualquier petición de título; tras el
   arreglo no existe petición de título, la delegación reviewer completa en
   modo real y **todas** las reservas del gateway quedan `settled`.
   La ruta reviewer es idéntica a la de architect (sin defecto por agente):
   fixture `test_delegate_reviewer_claude_real_via_synthetic_gateway` verde.

Jamás se relajó la reconciliación ni se convirtió ningún `settled_unknown`
histórico: las reservas ambiguas de los docs 34/36 y de los intentos
intermedios de esta sesión quedan como evidencia honesta.

## 2. Harness reproducible de pruebas (P0)

El `ran=3/errors=1` espurio del doc 36 fue un defecto del guion de aceptación
del coordinador (dos `unittest discover` en el mismo proceso: `sys.modules`
conservaba el módulo viejo tras la edición), no de la fábrica. Herramienta
permanente `scripts/run-project-tests.py`: subproceso fresco, `-B` +
`PYTHONDONTWRITEBYTECODE=1`, borrado de `__pycache__` previos, y manifiesto
JSON por stdout con comando exacto, cwd, entorno relevante (sin secretos),
sha256 de los `.py` de la raíz de pruebas, ids por prueba con estado terminal,
conteos, marcas de tiempo, `durationMs` y exit code real (un fallo sale como
`FAIL` con exit ≠ 0, jamás maquillado). Fixture
`test_run_project_tests_harness_manifest` (pasa → edita el módulo → la corrida
fresca ve el comportamiento nuevo y reporta el `FAIL`).

## 3. `toolCalls` auténtico (P1)

En vivo quedaba `{}`: el conteo solo leía la forma v1 (`parts[].tool`). El
serve v2 (`/api/session/:id/message`) devuelve `SessionMessageAssistant` con
`content[]` de tipo `SessionMessageAssistantTool` (`name`), según los tipos
del SDK instalado. Nuevo `countOpenCodeToolCalls` en `orchestration.ts`
(ambas formas; sin evidencia válida ⇒ `{}`) usado por `delegate.mts`, con
tests sobre la captura real RC8 (v1) y la forma v2. Verificado en vivo en la
Deep final: build `{read:5, edit:1}`, implementer `{read:3, edit:1}`.

## 4. Integración en el uso diario (P0)

Skills/agentes/comandos del plugin actualizados (las fuentes son
`native/plugin/…`; el build regenera el inventario con hashes):

- `skills/workflow`: toda delegación declara `taskNature`/`requiresEdit`
  (defecto seguro `read`/`false`); verificar perfil efectivo persistido y
  grant antes de delegar; instrucciones cortas por rutas (jamás pegar código
  o diffs: el especialista lee con herramientas); cierre con
  `objectiveStatus`/`testsStatus` honestos; pruebas con harness reproducible.
- `skills/plan`: traducir el plan a naturalezas por delegación, grant
  necesario (`ro` por defecto; `rw` solo build/implementer con edición real)
  y evidencia de cierre esperada.
- `agents/build` y `commands/build`: mismas reglas como responsabilidad del
  coordinador consultivo; `tester` de solo lectura que dictamina sobre el
  manifiesto del harness, no ejecuta.

## 5. Deep final 7/7 (proyecto sintético representativo)

Proyecto `project2/` del clon: `tinycalc.py` con `sub` defectuoso (`a+b`) y
sin `div`/`sign`; tests `test_tinycalc.py` + `test_sign.py`. Manifiesto
inicial del harness: exit 1, 2 errores de importación (baseline honesta).
Ronda `93ddb259-7a1e-4a9d-aa18-c202841b6868`, grants `ro`+`rw` humanos del
clon, instrucciones cortas por rutas:

| Agente | Motor/modelo efectivo | Resultado | Telemetría | `toolCalls` |
|---|---|---|---|---|
| architect | Claude / ember free | plan con diagnóstico correcto | conocida | — (ruta Claude) |
| reverse | OpenCode / flash Go→ember | defectos observados correctos | conocida | `{read:4}` |
| build | OpenCode (rw) | `sub` corregido, `div`+`ValueError` añadidos | conocida | `{read:5, edit:1}` |
| implementer | OpenCode (rw) | `sign(x)` añadido | conocida | `{read:3, edit:1}` |
| tester | OpenCode | dictamen sobre manifiesto: suite pasa | conocida | `{read:5}` |
| reviewer | Claude / ember free | veredicto libre: **correcto** | conocida | — (ruta Claude) |
| cloud-arbiter | Claude / ember free | veredicto libre: **apto** | conocida | — (ruta Claude) |

Harness del coordinador entre implementer y tester: **exit 0, 6/6 OK**
(manifiesto en el proyecto, con hashes e ids). `finish_run`:
`succeeded` / `objective=achieved` / `tests=passed` /
`certification:"not-granted"` (la Deep no otorga certificación integral).
Los eventos `usage-tokens` de la ruta Claude no llevan `toolCalls` (sí
`toolsUsed` en el resultado); la ruta OpenCode sí, ya con la forma v2.

Intentos intermedios honestos de esta sesión (ninguno repetido tras consumo):
- `85eb215b…`: agentes OpenCode bloqueados sin consumo por omisión del
  coordinador (`FACTORY_NATIVE_OPENCODE_ENABLED` ausente en el entorno del
  guion); architect/reviewer/arbiter Claude sí completaron y dictaminaron
  correctamente el código aún roto. Cerrada `failed/not-achieved/failed`.
- `a1639c0a…`: architect consumido y fallido por reconciliación **antes** de
  la corrección del título (misma causa raíz). Cerrada igual, sin reintento.
- La ronda final es una ronda nueva sobre el mismo proyecto aún intacto en
  su estado inicial, con la causa raíz corregida y regresión sintética verde.

## 6. Cobertura de skills: qué quedó evidenciado y qué no

Escenarios combinados ejecutados en la Deep final (aplicación real, no
invocación nominal): `workflow` y `plan` (coordinador), `implementation-plan`
(plan del architect), `project-discovery` (architect/reverse sobre el
proyecto), `systematic-debugging` + `test-and-repair` (build corrige con
evidencia de tests y harness), `independent-review` (reviewer),
`metric-collector` (manifiesto del harness con hashes/ids/tiempos) y
`reverse-engineer-anything` en su rol (análisis de `tinycalc`; objetivo
trivial, evidencia débil). **Pendientes, sin evidencia viva**:
`security-audit`, `security-scan`, `dependency-audit`, `java-build-quality`,
`spring-boot-architecture` (exigen un proyecto Java/seguridad representativo
y escenarios propios; no se maquillan). `continuous-workflow`/`status` quedan
como disciplina del coordinador sin escenario aislado. MCP: 9/9 operados
(doc 33); Context7 adjunto al hijo Claude sin despacho certificado del hijo
(frontera ya documentada).

## 7. Verificación y límites

- Suites completas tras los cambios: piloto **92/92**, orquestación
  **678 + 22**, `typecheck` OK. Plugin reinstalado desde el build actual;
  canónico intacto (`4108b88c1f36f8c4…`) tras cada paso.
- Sigue sin certificación integral, sin RC9 y sin ASE (bloqueados por diseño
  hasta su propio gate). Go-Claude/flashes Go continúan
  `tools-not-verified`; la contingencia operativa verificada es Ember free
  ($0) y LM Studio local.
- Pendiente operativo (no bloqueante para el uso diario): escenario Java
  para `java-build-quality`/`spring-boot-architecture` y escenario de
  seguridad para `security-audit`/`security-scan`/`dependency-audit`, con
  rutas gratuitas/locales y un intento por delegación.
