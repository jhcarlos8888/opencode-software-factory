# Cierre técnico de RC6: identidad efectiva enlazada, consumo ambiguo en contingencia, estabilidad de pruebas y preparación de aceptación

**Alcance:** solo las cuatro correcciones del cierre, sin ampliación arquitectónica y **sin cambio de versión** (sigue `0.1.0-rc.6`). No se ejecutó ninguna auditoría externa nueva. ASE continúa bloqueado hasta cumplir sus condiciones de entrada; el desarrollo general se detiene y el producto pasa a aceptación operativa con el propietario.

## §1 Identidad efectiva

Defecto corregido: `finishInvocationRecord` recibía `r.model` en la ruta Claude de éxito, pero `ClaudeNativeResult` y `ClaudeSubprocessResult` declaran `observedModelId`/`observedModelIds`, no `model` — el valor era siempre `undefined` y la evidencia caía al candidato autorizado sin observar.

- La identidad persistida es ahora la **observada y normalizada**: `observedEffective` (último identidad observada resuelta con `effFor`/`modelIdentityMatches` contra los candidatos autorizados). Si ninguna identidad observada casa, la invocación ya falla antes (`identity_mismatch`/`identity_unknown`), como hasta ahora.
- **Enlace gateway auténtico:** en modo gateway el guard de auditoría corre con `record:false` (no genera decisión propia). La nueva `gatewayCredentialDecisionLink()` (`router-guard.mts`) resuelve la decisión que el gateway creó para la credencial efímera de la invocación: prefiere reserva `settled` con intento `success` cuyo modelo observado normaliza al efectivo, y persiste ese `famr_decision_id` junto al modelo observado. Sin reservas para la credencial devuelve `null` (jamás se inventa el enlace). Aplica también al cierre de invocaciones fallidas en modo gateway.
- **Certificador:** distingue tres estados que antes se confundían — enlace **ausente** (`missingLinks`: efectiva sin decisión), enlace **inválido** (`invalidLinks`: decisión inexistente, de otro agente/motor, fuera del hilo del run y de los segmentos, sin reserva, o decisión gateway sin intento exitoso observado equivalente al efectivo) y enlace **válido**. Que un id no nulo exista ya no basta. La prueba de aceptación integral mutila un enlace real (NULL y luego id colgante) y verifica que `identidad_invocaciones` falle en ambos casos y vuelva a pasar al restaurar.

## §2 Consumo ambiguo durante contingencia

Nuevo comportamiento del gateway (`settleOnSuccess`): si cualquier intento previo de la cadena no fue probado sin inferencia (p. ej. un 429, cuyo consumo es desconocido), el éxito posterior **no** liquida la reserva como conocida: se liquida `settled_unknown`. La respuesta sí se entrega al cliente y el intento exitoso registra `priorAmbiguousConsumption: true` (más cabecera `x-factory-prior-consumption-unknown` cuando aplica), pero el consumo total jamás se declara conocido.

La reconciliación ya era coherente con esto y ahora queda unificada sin excepciones: `gatewayCredentialUsage` marca `known=false` ante cualquier `settled_unknown`, y el ledger de auditoría cuenta esas reservas como desconocidas. Al contrario, un rechazo probado (401) seguido de éxito sí liquida conocido: la prueba nueva cubre ambos casos (401→éxito `settled`; 429→éxito `settled_unknown` con intentos `[http_429, success]`). No se repite ninguna solicitud ambigua ni se asume consumo cero sin evidencia.

## §3 Estabilidad de pruebas

Con `python3 -W error::ResourceWarning` la suite completa quedó en **67/67 con cero warnings** (tanto `pytest` como `unittest`). Causas raíz corregidas en `test_missionX_gateway_consumption_classification`:

- **Unclosed file:** el pipe `gw.stdout` del subproceso gateway se iteraba con `for line in gw.stdout` y nunca se cerraba. Ahora se lee con `readline()` acotado y se cierra en el `finally` (con `wait` tras `kill` si el `terminate` no basta).
- **Unclosed socket:** el stub HTTP de upstream solo llamaba a `shutdown()`; faltaba `server_close()`. Añadido.
- **BrokenPipeError:** el handler del stub escribía tras la cancelación del cliente (escenarios `delay`/`partial`). El handler ahora envuelve su cuerpo capturando `BrokenPipeError`/`ConnectionResetError` y el servidor usa un `handle_error` silencioso para desconexiones esperadas del cliente; además `call_gw` cierra la respuesta (`resp.close()`) en todos los caminos.

**Caso `ERR_ASSERTION` 3≠2 (orquestación, registrado en el doc 24):** no reproducido tras la corrección. Se ejecutaron 10 corridas completas consecutivas de `test:orchestration` (687 comprobaciones ✔, incluida una ronda de 4 en paralelo bajo carga) y 10 corridas del subconjunto de archivos con conteos estrictos (`security-audit-api`, `database`, `engine-activity`, `security-audit-persistence`, `security-audit-migration`), todas rc=0. La única ocurrencia fue la primera corrida tras la Misión X, inmediatamente después de la suite nativa de 80 s (máquina cargada). Queda registrado como **transitorio no reproducido**: no se debilitó ninguna aserción para ocultarlo y debe vigilarse durante la aceptación.

## §4 Lista breve de comandos (aceptación real y uso experimental diario)

```bash
# 0) Posición: confirmar el checkpoint y que no hay cambios locales
git status -sb && git log --oneline -3

# 1) Reconstruir el artefacto del plugin (el builder no sobrescribe dist/)
rm -rf native/dist && python3 native/build.py
claude plugin validate native/dist/factory --strict
claude plugin validate native/dist --strict

# 2) Verificación offline completa (sin inferencia ni consumo)
python3 -W error::ResourceWarning -m unittest native.test_pilot   # 67/67, 0 ResourceWarning
python3 scripts/provision-provider-secrets.test.py                # 8/8
bash scripts/verify-factory.sh                                    # strict (repetir ×2 en aceptación)
(cd control-center && npm run verify)                             # orquestación + tipos + strict

# 3) Disponibilidad de rutas: UNA comprobación por ruta, sin inferencia.
#    lmstudio-probe jamás arranca el servidor: ábrelo tú y pulsa Start Server.
python3 scripts/lmstudio-probe.py

# 4) Gateway FAMR: solo con ruta autorizada, proveedor habilitado y token del operador
FACTORY_GATEWAY_TOKEN=<token-del-operador> FACTORY_GATEWAY_PROVIDERS=openrouter \
  scripts/run-factory-gateway.sh

# 5) Uso experimental cotidiano: sesión de Claude Code con factory@factory-local.
#    Ejecutar audit_preflight ANTES de cada auditoría; si no marca ready, no ejecutar.
#    Una sola instancia por estado: jamás dos ejecuciones sobre el mismo STATE_DIR.

# 6) Aceptación real acotada (SOLO con ruta autorizada Y disponible):
#    fixture pequeño nuevo -> audit_run_real -> audit_remediation_cycle_simulated
#    enlazado {auditRunId, fingerprint} -> evaluate_certification (mismo linaje).
#    Jamás repetir solicitudes con resultado desconocido: reanudar solo con
#    resumeRunId (instancias nuevas autorizadas), nunca reenviar ambiguas.

# 7) Comprobar que nada global cambió (asignaciones canónicas intactas):
python3 -c "import sqlite3,os;db=sqlite3.connect('file:'+os.path.expanduser('~/.local/state/factory-gateway/control-center/control-center.sqlite')+'?mode=ro',uri=True);print(db.execute('SELECT agent_id,enabled FROM agent_assignments ORDER BY agent_id').fetchall())"
```

Reglas que no cambian durante la aceptación: no descargar modelos ni consumir suscripciones sin autorización; OpenCode Go solo con autorización expresa, cuota incluida y Use Balance desactivado; asignaciones originales intactas (sin modificar: el paso 7 las lista tal como las dejó el propietario); el servicio clásico no se toca.

## §5 Resultados de este cierre (2026-12-13)

- `python3 -W error::ResourceWarning -m pytest test_pilot.py -q` → **67/67, 0 warnings**; `python3 -W error::ResourceWarning -m unittest native.test_pilot` → **67/67 OK**, sin `ResourceWarning` ni `BrokenPipeError`.
- `npm run test:orchestration` → rc=0 (687 ✔); subconjunto de conteos estrictos ×10 → rc=0.
- `python3 scripts/provision-provider-secrets.test.py` → **8/8 OK**.
- `bash scripts/verify-factory.sh` ×2 → rc=0 en ambas.
- Escaneo de secretos sobre el diff frente a `482172f`: sin hallazgos.
- **Sin auditorías externas nuevas**, sin descargas de modelos, sin cambios en asignaciones canónicas ni en la configuración global del usuario.

**Decisión de versión:** este cierre corrige defectos dentro del checkpoint RC6 sin ampliar alcance; por instrucción expresa del cierre la versión se mantiene en `0.1.0-rc.6` (ningún incremento por documentación). RC6 sigue **sin certificación integral**: B y C continúan bloqueados por componentes y ASE permanece condicionado a la certificación del núcleo. El desarrollo general se detiene aquí; lo que sigue es la aceptación operativa con el propietario usando la lista de §4.
