# Misión VII — Auditorías reanudables, certificador endurecido y cierre RC3

Estado: correcciones implementadas y verificadas sintéticamente; la
certificación real de auditoría sigue **no alcanzada** (ver §3 y veredicto).
Esta misión resucita la reanudación de auditorías en la edición nativa,
endurece el certificador contra el consumo desconocido, completa la
superficie de seguridad pendiente y corrige una afirmación falsa del
documento 20. No se modificaron asignaciones canónicas, no se habilitó
consumo de suscripción y no se ejecutó ninguna solicitud dos veces.

## §1 Reanudación (`resumeRunId`) en `audit_run_real`

`audit_run_real` acepta ahora un `resumeRunId` opcional (validado: cadena
no vacía ≤64; cualquier otro argumento sigue siendo error). Semántica:

- **Prechecks fail-closed antes de invocar nada:** el run existe
  (`resume_run_missing`), está `incomplete` (`resume_not_incomplete`: un
  run completo o cancelado jamás se reanuda), el proyecto actual coincide
  con el persistido (`resume_project_changed`) y el perfil es el original
  (`resume_profile_changed`; el perfil manda sobre economía y no se
  «mejora» de categoría al reanudar). `scopePaths` es obligatorio solo en
  runs nuevos; en reanudación manda el alcance persistido (el orquestador
  además verifica identidad de fuente/snapshot: `resume_source_changed`).
- **Semilla de consumo (jamás perdida):** se suman las reservas gateway
  liquidadas del hilo (`router_decisions` por `credentialPrefix` →
  `gatewayCredentialUsage`) y los turnos desconocidos (máximo entre el
  artefacto de modalidad y las reservas `settled_unknown`). El presupuesto
  declarado en reanudación es el **tope total incluyendo lo histórico**:
  si la semilla ya lo agota, se rechaza sin invocar
  (`resume_budget_exhausted_pre`).
- **Lock anti-duplicado:** `native-resume.lock` (0600, `O_EXCL`, token
  aleatorio) en el directorio del run; un segundo segmento concurrente se
  rechaza (`resume_locked`); solo se considera obsoleto tras
  `maxDurationMs + 300 s` de inactividad y se libera en `finally` (solo si
  el token coincide).
- El resultado expone `resumedFrom`, `seedTokensUsed` y
  `seedUnknownUsageTurns`; el id de ejecución gateway lleva sufijo único
  por segmento. El backend del orquestador ya hidrataba work-state,
  presupuesto y plan de reanudación (sin cambios en esta misión).

Regresión: `test_audit_resume_and_certifier_unknown_consumption` —
segmento 1 con presupuesto mínimo termina `incomplete`; negativas de
perfil/inexistente sin invocar; segmento 2 reanuda el **mismo runId** sin
`scopePaths` y completa; reanudar el ya completo se rechaza.

## §2 Certificador endurecido

- **Criterio nuevo `consumo_conocido_completo`:** exige
  `unknownUsageTurns === 0` en el artefacto de modalidad **y** cero
  reservas `settled_unknown` para el hilo (todos los segmentos). Ningún
  criterio se eliminó para alcanzar un PASS; un run con consumo ambiguo
  histórico queda bloqueado aunque su cobertura se complete después.
- **`identidad_invocaciones` pasa a identidad efectiva:** las invocaciones
  `succeeded` deben estar identificadas (engine/modelo) y no puede quedar
  ninguna `running`. Los intentos históricos `failed`/`cancelled` no se
  borran: se reportan en el detalle y su consumo ambiguo bloquea vía el
  criterio anterior, no vía identidad. (La tabla de invocaciones solo
  persiste identidad declarada; la identidad efectiva observada la exige
  el invocador en tiempo de ejecución: `identity_mismatch` ⇒ invocación
  fallida, jamás éxito.)
- `readExecutionMode` ahora también devuelve `unknownUsageTurns` validado.

## §3 Intento real de reanudación (A6): mecanismo probado, cierre bloqueado

Se reanudó **una sola vez** el run real incompleto A6
(`real-9b8c9474…`, harness aislado, mismo perfil `quick`, presupuesto total
ampliado a 900 000): el segmento conservó el runId, sembró exactamente
179 777 tokens históricos y 1 turno desconocido, y **no repitió ninguna
invocación** (0 nuevas). Resultado honesto: `incomplete`
(`deadline_exceeded`), por dos bloqueos independientes y deliberados:

1. El orquestador persiste un **deadline absoluto de duración total** que
   «jamás se resetea al reanudar» (invariante con test propio:
   *resume of an expired run keeps the original deadline and launches zero
   new invocations*). A6 venció hace tiempo; reanudarlo no puede lanzar
   trabajo sin violar esa invariante, que esta misión no debilita.
2. A6 acumula consumo desconocido (`unknownUsageTurns=1`,
   1 reserva `settled_unknown`): aun completando cobertura, el criterio
   `consumo_conocido_completo` lo bloquearía. Correcto por diseño (§2).

Conclusión: la reanudación queda **demostrada en contrato y en real**
(sin pérdida de consumo ni re-ejecuciones), pero A6 no es completable ni
certificable. Un cierre real exige un run nuevo cuyo primer segmento no
agote el deadline ni genere consumo desconocido —no se reinició nada en
esta misión (eso repetiría el patrón A3–A7 ya diagnosticado).

## §4 Rutas operativas de modelo (sin tocar asignaciones)

Las 7 asignaciones originales canónicas permanecen intactas y sin
autorización nueva no se consume ninguna suscripción.

- **LM Studio:** una única comprobación (`GET /v1/models`, puerto 1234):
  servidor apagado (conexión rechazada). No se descargó modelo alguno; la
  ruta sigue preparada (`scripts/lmstudio-probe.py`, proveedor registrado
  deshabilitado) y su contingencia **no** se presenta como certificada.
- **OpenCode Go:** verificado por su cliente oficial en la Misión VI
  (`opencode auth list` con la credencial almacenada; `opencode models`
  enumera `opencode-go/deepseek-v4.1-flash` y `deepseek-v4-pro` entre 31
  modelos). En esta misión **no** se ejecutó inferencia alguna: consumir
  la suscripción requiere autorización expresa del operador. Las rutas
  `opencode-go/*` siguen registradas-deshabilitadas en FAMR.

## §5 Seguridad

- **Log de depuración de auditoría sin fragmentos crudos:** las líneas de
  éxito guardan metadatos (`chars`, `sha256` truncado a 16 hex,
  `firstChar`/`lastChar`) en lugar de cabeza/cola del texto. El destino
  (opt-in por entorno, 0600, rotación >256 KiB) se rechaza si es un
  symlink (`lstat` previo a escribir).
- **REA-lite con aislamiento efectivo compatible (opt-in):** con
  `FACTORY_REA_SANDBOX=1`, REA se ejecuta bajo `bwrap` reutilizando la
  maquinaria de grants del sandbox general (mount namespace, proyecto
  según grant ro/rw, única raíz escribible efímera, red desacoplada
  siempre, estado administrativo jamás enlazado, lista de binds prohibidos
  espejo de la del invocador general). Sin `FACTORY_NATIVE_STATE_DIR` o
  sin grant vigente para el proyecto es **fail-closed: REA no se ejecuta**.
  Sin la marca rigen las capas propias ya endurecidas (confinamiento
  canónico, inspección fail-closed de symlinks/sensibles, env allowlist,
  límites, kill por grupo) y la evidencia declara `sandboxed: true/false`
  — nunca se presenta `loopback-only` como aislamiento de red real.
  Regresión: `test_rea_lite_sandbox_failclosed_and_bwrap` (sin estado no
  hay ejecución; con grant `ro` el fake `rea` corre bajo bwrap y no puede
  escribir el proyecto).

## §6 `structured_output`: errata del documento 20

La afirmación del documento 20 («`structured_output` no existe como campo
de `SDKResultSuccess`») era **falsa**: el SDK 0.3.322 sí lo declara
(`sdk.d.ts:6202 structured_output?: unknown` y `outputFormat?: OutputFormat`
en opciones, :2058); la verificación de la Misión VI cortó la ventana de
tipos antes de esa línea. Corregido en el documento 20. El colector ahora
expone `structuredOutput` tal cual desde el evento terminal (también en
`ClaudeNativeResult.structuredOutput`), sin sustituir jamás al `result`
terminal —la solución aceptada de la Misión VI se mantiene— y sin activar
`outputFormat` con proveedores reales hasta demostrar compatibilidad
sintética por ruta. Caso 10 añadido al driver sintético del colector
(`TOTAL pass=10 fail=0`).

## §7 RC3 — verificación

- `test_pilot.py`: **61/61** (también con `-W error::ResourceWarning`).
- `provision-provider-secrets.test.py`: **8/8**.
- `claude plugin validate --strict` ×2 (artefacto y marketplace): PASS.
- `npm run verify` (control-center): PASS (rc=0; backend sin cambios).
- `git diff --check` limpio; escaneo de patrones de secretos sobre los
  objetos nuevos: sin hallazgos. Commits pequeños por sección; push normal.

## Veredicto y acciones humanas restantes

**Certificación integral: NO alcanzada.** Por componentes:
(A) núcleo con un proveedor y rutas parciales reales —la reanudación está
demostrada, pero ningún run real está completo—; (B) contingencia
multiproveedor bloqueada (LM Studio apagado; OpenCode Go sin autorizar);
(C) auditoría/remediación no certificada: A6 es incompletable por deadline
persistido y consumo desconocido, y su criterio nuevo lo bloquearía aun
completando cobertura. ASE sigue bloqueado.

Acciones del operador (únicas vías honestas de cierre):

1. Iniciar LM Studio (Qwen3-Coder-30B) o autorizar inferencia OpenCode Go.
2. Lanzar un run real nuevo con presupuesto de duración holgado desde el
   primer segmento y reanudarlo por segmentos **dentro** de esa ventana,
   hasta `complete` con `unknownUsageTurns=0` y cero `settled_unknown`.
3. Solo entonces, certificación integral y desbloqueo de ASE.
