# Misión IX — Cierre del orquestador y certificación funcional

Estado: identidad de invocaciones persistida, cobertura reanudable,
preflight autoritativo y reconciliación por motor corregidos y verificados
(sintético integral PASS; intento real acotado sin certificación por
limitación del upstream gratuito). La certificación integral sigue **no
alcanzada**; ASE permanece bloqueado. Versión **0.1.0-rc.5**.

## §1 Persistencia de identidad de invocaciones nativas

El invocador nativo (`native/runtime/audit.mts`) ya ejecuta el mismo ciclo
que la ruta original de `execution.ts`: `recordSecurityAuditInvocation` al
inicio de **toda** invocación (también de las denegadas por FAMR),
`setSecurityAuditInvocationSession` con la sesión real cuando se conoce y
`finishSecurityAuditInvocation` en **todos** los retornos terminales
(bloqueo FAMR, éxito Claude, fallo Claude, éxito OpenCode y error OpenCode
antes de relanzar). Si el registro inicial falla, la invocación nace
fallida (fail-closed) y queda diagnosticada en el log de depuración sin
secretos: jamás invisible. El invocador simulado no se tocó.

Consecuencia verificable: el certificador ya no depende de filas ausentes;
`identidad_invocaciones` exige además `running = 0`, así que una fila
atrapada en `running` bloquea en vez de fingir éxito.

## §2 Cobertura efectiva al reanudar (orquestador)

Tres defectos impedían completar una auditoría interrumpida:

1. **Ola quick única entre segmentos.** `planSecurityAuditHuntWave`
   rechazaba toda ola con `wavesStarted >= 1` en perfil quick, incluso en
   una reanudación del mismo run: las unidades se diferían para siempre.
   Ahora acepta `allowQuickWaveContinuation` (opt-in explícito, por defecto
   ausente); el orquestador solo lo pasa cuando el segmento reanuda el
   mismo run (`ctx.resumed`). El límite por ejecución
   (`wavesRun >= 1` en `phaseTwoHunting`) y el presupuesto total persistido
   se siguen aplicando: no amplía ni gasto ni ventana. El test de
   presupuesto previo sigue rechazando sin la opción (invariante intacto) y
   un caso nuevo acredita la continuación dentro del total persistido.
2. **Unidades deferred invisibles.** Al reanudar, las unidades `deferred`
   por motivos de presupuesto/ola (`hunt_budget_exhausted`,
   `budget_cannot_reserve_critics_and_validation`,
   `critic_budget_exhausted`, `quick_profile_single_wave`) vuelven a
   `planned` antes de la fase de caza; la puerta de la ola puede volver a
   diferirlas si de verdad no hay financiación. Otros diferimientos no se
   resucitan.
3. **Owner fresco con solo dos intentos.** La elección de hunter probaba el
   candidato del cursor y como máximo uno más; ahora barre el pool completo
   desde el cursor hasta hallar un owner fresco.

## §3 `audit_preflight` autoritativo

Reescrito: por especialista distingue `assigned` (asignación en BD),
`enabled` (habilitada), `registered` (modelo en el registro FAMR),
`eligible` (habilitada **y** ruta autorizada por `routerGuard` con
`record:false` —sin decisión, sin reserva, sin consumo— para el modelo
exacto asignado), `available` (elegible sin bloqueo del guard: un cooldown
o una cuota desconocida deniegan, jamás se confirman) y `ready` (disponible
más gates de motor y grant bwrap `ro` cuando el sandbox está activado).
Reproducido y corregido el defecto anterior: con asignaciones deshabilitadas
o un modelo ficticio ya no se afirma `allSpecialistsEligible`. Acepta un
`resumeRunId` opcional y reporta ventana persistida, `deadlineAt`, tiempo
restante y expiración sin tocar estado. Sigue sin autorizar ejecución: cada
invocación revalida guard, reserva y gates.

## §4 Reconciliación y certificación por motor

- El artefacto de modalidad persiste `tokensByEngine {claude, opencode}`
  (tokens conocidos por motor, semilla incluida). El acumulado se calcula
  por motor: `artefacto + max(0, gatewayConocido − artefactoClaude)` —el
  gateway solo sirve a Claude, así que compararlo contra el total (que
  incluye OpenCode) inflaba o perdía consumo—. La semilla de reanudación
  usa la misma fórmula. Sin desglose histórico se deriva (Claude = gateway
  conocido acotado al total; OpenCode = resto), nunca un 0 inventado.
- `consumo_conocido_completo` también falla ante
  `recon.unknownRequests > 0` (solicitudes gateway liquidadas con consumo
  malformado desconocido), no solo ante `settled_unknown`. El detalle
  público del criterio incluye el nuevo contador.

## §5 Aceptación sintética integral

Nuevo test `test_missionIX_integral_synthetic_acceptance` (doble de
contrato, estado aislado): preflight autoritativo con negativas (asignación
deshabilitada y modelo ficticio jamás elegibles) → segmento 1 con
presupuesto parcial (ola iniciada, cazador excede el tope tras liquidar
consumo conocido) → identidad persistida por invocación (éxitos y fallos
históricos, ninguna fila en `running`; `tokensByEngine` presente) →
negativas de reanudación fail-closed (fuente cambiada:
`resume_source_changed`; presupuesto inferior a la semilla:
`resume_budget_exhausted_pre`) → preflight de reanudación con ventana y
deadline → segmento 2 que completa el mismo run sin unidades
`planned`/`deferred` → certificación determinista (BLOQUEADO solo por
modalidad de contrato; identidad y consumo superan sus criterios) →
remediación sintética (`verified_fixed`) → recertificación con el mismo
veredicto. Las negativas preexistentes se conservan: identidad Claude
desajustada, consumo desconocido histórico por segmento y
procedencia/lock (Misiones VII–VIII).

## §6 Aceptación real acotada

LM Studio: un único chequeo, apagado (sin reintentos); OpenCode Go sin
autorización nueva, sin consumo. Intento único con Ember gratuito en copia
aislada del estado y del proyecto (asignaciones solo habilitadas en la
copia), grant bwrap `ro`, ventana 3 600 000 ms / 60 invocaciones y
presupuesto 600 000 tokens, con preflight autoritativo previo:

- Segmento 1: 3 invocaciones de reconocimiento efectivas por el gateway
  (contingencia FAMR al modelo gratuito); la cuarta falló en el adaptador
  y un cazador fue denegado por el guard a raíz del cooldown `gateway-429`
  del upstream gratuito. El consumo de la invocación fallida quedó
  `settled_unknown`: ese run ya no puede certificarse (diseño fail-closed),
  aunque la cobertura sí podría haberse completado.
- Segmentos 2–4 (reanudaciones dentro de la ventana persistida; la cuarta
  tras expirar el cooldown inicial): cazadores denegados por guard o fallo
  instantáneo del adaptador mientras el upstream gratuito renovaba el 429.
  Ninguna invocación ambigua se repitió jamás; cada reanudación lanzó
  instancias nuevas.
- Certificador final del run `real-eb2665d8…`: **BLOQUEADO** por
  `consumo_conocido_completo` (5 `settled_unknown`, 5 solicitudes gateway
  desconocidas, 2 turnos desconocidos históricos) y
  `estado_terminal_completo` (`incomplete`). Superan con evidencia:
  modalidad real, consistencia de prefijo, **identidad de invocaciones
  (3 efectivas identificadas, 5 fallidas históricas conservadas, 0
  `running`)**, procedencia por segmento (4 segmentos reales), presupuesto
  acumulado por motor (158 397/600 000), validadores oficiales,
  finalización persistida e integridad SQLite.

Conclusión honesta: la identidad persistida y la reconciliación por motor
quedan demostradas en real; la completitud de cobertura en real no se
demostró por la limitación del upstream gratuito (429 sostenido tras las
primeras invocaciones), no por el plan de reanudación, que sí queda
demostrado en sintético (§5).

## §7 Verificación RC5

- `test_pilot.py`: **64/64** (nuevo: aceptación integral IX).
- Backend: presupuesto **27/27** (nuevo caso de continuación), orquestador
  **78/78**, `npm run verify` rc=0.
- `provision-provider-secrets.test.py`: **8/8**. Strict ×2 PASS.
  `git diff --check` limpio; escaneo de secretos sobre el diff desde
  `7b27d6f`: sin hallazgos. Push normal.

## Veredicto y acciones humanas restantes

**Certificación integral: NO alcanzada.** Por componentes: (A) núcleo
funcional reforzado (identidad, cobertura reanudable, preflight y
reconciliación por motor verificados); (B) contingencia multiproveedor
bloqueada (LM Studio apagado; OpenCode Go sin autorización); (C)
auditoría/remediación: aceptación sintética integral superada y evidencia
real parcial sólida (identidad/procedencia/presupuesto/validadores), pero
sin un run real completo certificable —el intento quedó contaminado por
consumo desconocido histórico y el upstream gratuito no sostuvo la caza—.
ASE bloqueado.

Acciones del operador:

1. Repetir la aceptación real §6 cuando el upstream gratuito no esté
   limitado (o autorizar una ruta con cuota conocida) y dejar que la
   cobertura complete dentro de la ventana; sin 429 intermedios.
2. Iniciar LM Studio o autorizar OpenCode Go (solo cuota incluida) para
   desbloquear el componente B.
3. Solo con un run real completo cuyo consumo sea íntegramente conocido,
   certificar el núcleo; ASE después.
