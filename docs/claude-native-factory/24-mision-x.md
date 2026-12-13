# Misión X: reconciliación por motor, clasificación de consumo del gateway, `audit_preflight` completo, identidad efectiva enlazada y cierre RC6

**Estado:** correcciones funcionales §1–§4 verificadas por pruebas; aceptación real acotada §5 **no ejecutada** por bloqueo externo (sin ruta autorizada y disponible); RC6 como checkpoint de correcciones, **no** certificación integral. ASE permanece bloqueado.

## §1 P0 — `tokensByEngine`: lectura, semilla y reconciliación

- `readExecutionMode()` (`native/runtime/audit.mts`) valida estrictamente `tokensByEngine`: ambos contadores deben ser enteros seguros ≥ 0; en caso contrario el mapa completo se descarta (jamás se sintetizan valores). Este era el defecto P0 que volvía invisible el desglose en rutas de solo lectura.
- Semilla de reanudación: el subtotal Claude se siembra como `max(artefactoClaude, knownTokens del gateway)`. El caso canónico (artefacto 150 con 50 Claude visibles; gateway reconciliado 80 Claude) acumula **180 = 80C + 100O**: nunca el fallback 150 ni una re-suma creciente en cada reanudación.
- `reconcileAuditSegments` incorpora las reservas directas del run (`thread_id = runId`): `directSettledUnknown`, tokens reservados directos y pendientes alimentan `seedUnknownTurns` y el criterio `consumo_conocido_completo` del certificador, que FALLA con detalle ante directos desconocidos o pendientes.
- `audit_get_run` expone `tokensByEngine` validado.
- Prueba: `test_missionX_tokens_by_engine_reconciliation` (lectura estricta con mapa malformado descartado, semilla sin doble conteo, artefacto canónico 180 legible por `audit_get_run` y por la fórmula del certificador).

## §2 P0 — Clasificación de rechazo del gateway: liberación en cero solo con prueba

El gateway (`native/runtime/gateway.mts`) clasifica cada intento de la cadena y conserva marcas por cadena:

- **Probado sin inferencia** (liberable en cero conocido): bloqueos locales previos al envío, `pre-send-rejected` (errores de conexión previos al envío), 401/403/404 completos y 400 con cuerpo de error estructurado.
- **Ambiguo** (jamás se asume cero): 429, 5xx, timeouts, cancelación tras el envío, stream parcial, desajuste de identidad y uso desconocido. Ante un ambiguo no hay liberación ni repetición en contingencia: la reserva queda `settled_unknown`.
- Al agotar la cadena, la reserva se liquida en `{inputTokens:0, outputTokens:0}` **solo si** todos los intentos fueron probados; se registra el intento de cierre `proven-no-inference-chain`. En cualquier otro caso: `settled_unknown`.

Consecuencia honesta: las cadenas 429 de la Misión IX permanecen desconocidas (el 429 nunca se asume cero); lo que §2 corrige es el mecanismo que liquidaba desconocido incluso cadenas íntegramente probadas. No se modificaron reservas históricas sin evidencia auténtica.

Prueba: `test_missionX_gateway_consumption_classification` con upstream sintético local — cadena 401→404→401 liquidada en cero y reanudación posterior sana; 429→éxito en contingencia con liquidación conocida y cooldown; 500 sin fallback; cadena 429 completa desconocida; stream parcial y cancelación desconocidos. La matriz histórica de Fase III se actualizó: la cadena 404/404 registra además el intento de cierre probado.

## §3 P1 — `audit_preflight` completo

- Corregido el crash por precedencia en estado vacío: `enabled` se evaluaba sobre el resultado de un `&&` sin paréntesis y leía `.enabled` de `undefined` (reproducido con estado vacío; ahora falso sin lanzar).
- El esquema MCP de `audit_preflight` declara `resumeRunId` (antes solo existía en la descripción).
- Una ventana inválida por entorno se reporta en `window.error` sin lanzar: el diagnóstico no inventa ventana.
- Sonda TCP real del gateway (loopback, 1200 ms) cuando `FACTORY_NATIVE_CLAUDE_GATEWAY_URL` está configurada: `gates.gatewayReachable`; un especialista vía gateway solo está `ready` si el gateway responde. Configuración declarada ≠ disponibilidad probada.
- Elegibilidad por contingencia: se comprueban con el guard (sin registrar) los candidatos distintos de la semilla; las rutas autorizadas se listan en `contingencyRoutes` (máx. 3). El modelo exacto ficticio jamás figura como ruta.
- `resume.budget` expone `{budgetTokens, tokensUsed, tokensByEngine, exhausted}`; la validez de la ventana y del presupuesto por entorno afecta a `ready`.
- Prueba: `test_missionX_preflight_empty_and_matrix` (estado vacío sin crash, ventana inválida reportada, gateway inalcanzable y sandbox sin grant ⇒ nada listo, run inexistente sin deadline inventado).

## §4 — Identidad efectiva enlazada y remediación vinculada

- Columnas aditivas `effective_model` y `famr_decision_id` en `security_audit_invocations` (migración idempotente; valores históricos quedan `NULL`, sin fabricación retrospectiva). `setSecurityAuditInvocationFamrEvidence` persiste la evidencia solo cuando el guard decidió una ruta: el modelo observado al terminar la invocación (Claude) o el `effectiveModelId` autorizado (resto de motores).
- El criterio `identidad_invocaciones` del certificador exige además: ninguna invocación con decisión FAMR sin modelo efectivo (`effectiveMissing === 0`) y ninguna decisión colgante (todo `famr_decision_id` debe existir en `router_decisions`).
- `audit_remediation_cycle_simulated` acepta remediación **enlazada a un run existente** `{auditRunId, fingerprint}`: valida run completo y hallazgo confirmado, opera sobre el `projectPath` del run y devuelve `linkedExistingRun: true` con procedencia `simulated-linked`. Sin enlace conserva el comportamiento previo.
- La aceptación integral sintética (Misión IX) se actualizó: la remediación enlazada deja fila `verified_fixed` bajo el mismo run certificado.

## §5 — Aceptación real acotada: no ejecutada (bloqueo externo)

Comprobaciones únicas realizadas (sin repetir auditorías con Ember):

- **LM Studio**: un solo sondeo con `scripts/lmstudio-probe.py` → `servidor-inalcanzable` (conexión rechazada; el sondeo jamás arranca el servidor). Ruta no disponible.
- **Ember free (OpenRouter)**: registro canónico sin cooldowns activos, pero la evidencia de la Misión IX (429 sostenidos tras tres éxitos) no permite declararlo demostrablemente sin límite. La condición de §5 no se cumple.
- **OpenCode Go**: sin autorización expresa; no se habilitó consumo de suscripción (Use Balance desactivado).
- **Claude por suscripción**: sin autorización de consumo; no se utilizó.

Sin ruta autorizada **y** disponible, no se ejecutó ninguna aceptación real nueva. No se repitieron solicitudes con resultado desconocido ni se fabricaron filas retrospectivas. El run real de la Misión IX (`real-eb2665d8-…`) permanece permanentemente no certificable por consumo histórico desconocido, por diseño.

## §6 — Verificación ejecutada y RC6

Comandos reales y resultados (2026-12-13):

- `native`: `python3 -m pytest test_pilot.py -q` → **67/67** (incluye las tres pruebas nuevas de Misión X y la aceptación integral sintética actualizada).
- `control-center`: `npm run test:orchestration` → rc=0. (Una primera ejecución mostró un `ERR_ASSERTION` 3≠2 no reproducido en dos ejecuciones completas posteriores; se registra como transitorio no reproducido, sin ocultar.)
- `python3 scripts/provision-provider-secrets.test.py` → **8/8 OK**.
- `bash scripts/verify-factory.sh` ×2 → rc=0 en ambas.
- `cd control-center && npm run verify` → rc=0 (incluye typecheck `tsc --noEmit`).
- Escaneo de secretos sobre el diff frente a `2057624`: sin hallazgos (solo tokens sintéticos de prueba, ya presentes en el patrón del arnés).

Decisión de versión: las correcciones §1–§4 están verificadas por pruebas, por lo que se prepara **RC6 (0.1.0-rc.6)** como checkpoint de correcciones funcionales, en la misma línea que RC5. RC6 **no** es certificación integral: B y C siguen bloqueados por componentes y ASE permanece condicionado a la certificación del núcleo. Asignaciones canónicas intactas (siguen deshabilitadas); el estado global del usuario no se modificó.
