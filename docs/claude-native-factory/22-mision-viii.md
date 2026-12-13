# Misión VIII — Reconciliación definitiva y aceptación operativa

Estado: P0 de reconciliación/procedencia/lock corregidos y verificados
(sintético + un intento real acotado); la certificación de auditoría sigue
**no alcanzada** por cobertura incompleta del orquestador al reanudar y por
contingencia multiproveedor no disponible. Versión **0.1.0-rc.4**.

## §1 Reconciliación por segmento (P0 corregido)

Hallazgo (reproducido por ChatGPT con SQLite sintético y confirmado aquí):
la identidad gateway usa `thread_id = auditgw-<runId>[-segmento]`, pero la
semilla de reanudación y el certificador consultaban por `thread_id =
runId` — **ninguna** reserva de segmento reconciliaba jamás (la semilla
caía siempre al artefacto y `settled_unknown` leía siempre 0).

Corrección: relación persistida y explícita, sin prefijos como autoridad.

- Al crear la identidad gateway, el runtime ya persistía
  `execution_runs.configuration_snapshot_json.securityAuditGateway.auditRunId`
  por segmento; la reconciliación la lee como autoridad y la une al ledger
  de segmentos (§2).
- `reconcileAuditSegments` enumera los execId de **todos** los segmentos,
  resuelve sus `credentialPrefix` desde `router_decisions` (snapshot
  ilegible o sin prefijo ⇒ inconsistente), suma el consumo gateway conocido
  (con caché) por credencial y cuenta las reservas por estado:
  `settled`, `settled_unknown` (con la suma **exacta** de `max_tokens`
  históricos, jamás recalculada con el presupuesto nuevo) y `reserved`
  (pendientes).
- Sin tablas router: en modalidad real con segmentos es inconsistente
  (bloquea); en contrato/simulación cuenta cero actividad gateway (la
  modalidad ya bloquea la certificación por sí misma; jamás es un PASS).
- Semilla de reanudación: `max(artefacto.tokensUsed, gateway conocido)` con
  la reserva desconocida histórica exacta cuando manda el gateway; si están
  inconsistentes los registros, la reanudación se rechaza sin invocar.

## §2 Procedencia por segmento y presupuesto acumulado

- **Ledger `native-segments.json`** (0600, escritura atómica tmp+rename):
  cada corrida real/simula añade un registro {segmento, kind, contractBinary,
  execId gateway, perfil, ventana, presupuesto, resumedFrom} **antes** de su
  primera invocación. El artefacto único de modalidad se conserva por
  compatibilidad, pero ya no es la única evidencia: nunca se sobrescribe la
  procedencia histórica.
- **Anti-ascenso:** reanudar exige artefacto presente y de la misma
  modalidad que el segmento nuevo, y que ningún segmento histórico del
  ledger difiera (`resume_modality_mismatch` / `resume_provenance_missing`).
  Un run nacido contrato o simulación jamás puede adquirir modalidad real
  por reanudación.
- **Certificador**: conserva los criterios anteriores y añade
  `procedencia_segmentos` (ledger legible, ≥1 registro, todas las
  modalidades == artefacto, ningún `contractBinary` en real; sin ledger ⇒
  no certificable, fail-closed). `consumo_conocido_completo` exige además
  cero reservas pendientes y reconciliación consistente;
  `presupuesto_dentro_del_tope` usa el **acumulado reconciliado**
  `max(artefacto, gateway conocido)`.

## §3 Exclusión mutua y recuperación

El lock `native-resume.lock` se adquiere **antes** de las comprobaciones
autoritativas (estado, perfil, proyecto, alcance, reconciliación), que se
leen y revalidan dentro de la sección protegida; el peek previo solo
localiza el directorio para poder bloquear (y se revalida dentro). El lock
registra `{token, pid, at}`: jamás se elimina por antigüedad — solo se
aparta (rename a `.stale-*`) si el propietario está demostrablemente muerto
(`kill(pid,0)`), y un lock sin propietario verificable se rechaza
fail-closed. Liberación garantizada ante errores de validación (catch en la
adquisición), de preparación de entorno y en el `finally` principal
(cancelación incluida), siempre solo si el token coincide.

## §4 Ventana de auditoría configurable + preflight

- `FACTORY_NATIVE_AUDIT_MAX_DURATION_MS` (60 000..7 200 000) y
  `FACTORY_NATIVE_AUDIT_MAX_INVOCATIONS` (1..500) fijan la ventana **desde el
  primer segmento** (valores inválidos ⇒ error fail-closed, nunca default
  silencioso). La ventana elegida se persiste (artefacto + ledger); al
  reanudar manda la persistida y un override por entorno que difiera se
  rechaza (`resume_window_override_refused`): el deadline jamás se extiende
  en silencio. Son conceptos distintos y así se documentan en la salida:
  duración total ≠ timeout por invocación ≠ presupuesto de tokens ≠
  presupuesto de validaciones (subtope del orquestador) ≠ cuota externa.
- Nueva herramienta **`audit_preflight`** (solo lectura): por perfil,
  ventana efectiva y por defecto, elegibilidad de los 7 especialistas desde
  las asignaciones de BD, y gates de la ruta real (autorización, motor
  auxiliar, binario, contrato, módulo de consulta, gateway configurado).
  No invoca motores ni autoriza ejecución.

## §5 REA-lite operativo y seguro

- El perfil de plugin (`.mcp.json`) activa `FACTORY_REA_SANDBOX=1` en
  `rea_lite`; el estado llega del launcher (`factory-claude start` exporta
  `FACTORY_NATIVE_STATE_DIR`). Sin estado/grant vigente ⇒ REA-lite no
  ejecuta (fail-closed, sin contingencia fuera del sandbox).
- El análisis estático **exige grant `ro`** (uno `rw` se rechaza).
- **REA real verificado bajo bwrap**: el `rea` de nvm es un symlink a
  `lib/node_modules/rea-agents/scripts/rea.mjs`; sin resolverlo el target
  quedaba fuera de los binds (`execvp … No such file`). Ahora se ejecuta la
  ruta real y se enlaza el paquete completo. Resultado real: análisis JS
  completo (exitCode 0, `sandboxed=true`, red desacoplada, límites y
  cancelación intactos, proyecto intacto). Regresión:
  `test_rea_lite_real_rea_under_bwrap` (+rechazo de grant `rw`).

## §6 Aceptación con proveedores (una comprobación, sin consumo nuevo)

- **LM Studio:** sigue apagado (una única comprobación al puerto 1234:
  conexión rechazada). No se ejecutó la sonda (exige servidor), no se
  descargó nada; la ruta preparada no se certifica.
- **OpenCode Go:** esta misión no recibió autorización expresa ⇒ **cero
  inferencia** ejecutada (ni delegación ni reconciliación de consumo de
  suscripción); `Use Balance` intacto. Asignaciones canónicas conservadas.

## §7 Intento real acotado (fixture nuevo, ventana 1 h / 60 inv., 900k tokens)

Harness aislado (estado copiado, roster completo a Claude/Ember solo en la
copia; canónico intacto), con `audit_preflight` previo: los 7 especialistas
elegibles, ventana 3600000/60.

1. **Segmento 1:** sin grant de sandbox para el proyecto, la identidad
   gateway no nació y toda invocación cayó fail-closed
   (`claude_gateway_required`): 0 invocaciones, 0 tokens, sin consumo
   desconocido. Comportamiento correcto; error de preparación del harness.
2. **Resume (con grant ro creado):** misma identidad, semilla 0, 1 invocación
   exitosa (13 489 tokens conocidos), cierre `coverage_incomplete`.
3. **Segundo resume (dentro de ventana):** 0 invocaciones; persisten 2
   unidades sin cubrir. El plan de reanudación del orquestador no relanza
   hunters para unidades ya intentadas en segmentos previos (limitación del
   backend, fuera del alcance de esta misión; no se rediseñó para forzar el
   cierre). Se detuvo ahí (§6: no repetir indefinidamente).

Certificador sobre este run real: **BLOQUEADO** — fallan
`identidad_invocaciones` (la tabla del orquestador no persistió filas de
invocación para este run: 0 efectivas sin evidencia, jamás PASS por
ausencia) y `estado_terminal_completo` (`incomplete`). Pasan con evidencia
reconciliada de 3 segmentos gateway: modalidad real, consumo conocido
completo, procedencia (ledger real×2), presupuesto acumulado
(13 489/900 000, artefacto == gateway) y validadores.

## §8 Verificación RC4

- `test_pilot.py`: **63/63** (nuevas: reconciliación/procedencia/lock/
  preflight, REA real bajo bwrap, rechazo de grant rw).
- `provision-provider-secrets.test.py`: **8/8**. Strict ×2 PASS.
  `npm run verify` rc=0 (backend sin cambios). `git diff --check` limpio;
  escaneo de secretos sobre objetos nuevos: sin hallazgos. Push normal.

## Veredicto y acciones humanas restantes

**Certificación integral: NO alcanzada.** Por componentes:
(A) núcleo funcional —ruta real, reconciliación por segmento, procedencia y
consumo ahora sí verificables en real— pero sin auditoría completa que
certificar; (B) contingencia multiproveedor bloqueada (LM Studio apagado;
OpenCode Go sin autorización); (C) auditoría/remediación no certificada:
cobertura incompleta al reanudar (plan del backend) e identidad de
invocaciones no persistida por el orquestador en este run. ASE bloqueado.

Acciones del operador:

1. Iniciar LM Studio o autorizar OpenCode Go (solo cuota incluida).
2. Decidir el arreglo del plan de reanudación del orquestador (relanzar
   unidades pendientes con instancias nuevas) y de la persistencia de
   filas de invocación — trabajo de backend acotado, no de esta misión.
3. Repetir la aceptación §7 con ese arreglo; solo entonces certificar.
