# 31 — Cierre funcional de las contingencias económicas (RC8)

> Cierre de ejecutabilidad de las contingencias ya configuradas (docs 29–30),
> sin nueva versión (sigue `0.1.0-rc.8`), sin ASE y sin certificación integral.
> La propuesta definitiva sigue **sin aplicar**: este cierre solo modifica
> datos de rutas verificadas en el ejecutor y regenera su hash.

## §1 Claude: contingencia antes de reclamar (`native/runtime/delegate.mts`)

`runClaudeReal` evalúa ahora, **antes** de reclamar la ejecución, la semilla y
los candidatos FAMR (`listFamrCandidates` seed-first + `routerGuard`
`record:false` por candidato):

- `authorizedModels` = solo admitidos (la semilla primero si es admitida); el
  subproceso recibe el **primer admitido** como `modelId`; la credencial
  efímera vincula exactamente ese conjunto.
- Si la semilla no es admitida, manda la primera contingencia admitida y se
  registra `delegation-famr-contingency` (snapshot histórico intacto).
- Ningún admitido ⇒ `blocked` con las razones por candidato, el agente sigue
  `queued`, sin reclamación, sin credencial y sin inferencia.
- Sin reintento automático ante consumo ambiguo: una invocación, un modelo
  primario efectivo; el fallo del upstream no salta a otro candidato.

Prueba sintética: `test_contingency_claude_seed_exhausted_synthetic` (semilla
`quota_kind=exhausted` ⇒ contingencia ejecuta; todas agotadas ⇒ blocked sin
tocar el upstream; upstream 500 ⇒ jamás reintenta la semilla).

## §2 OpenCode: rutas ejecutoras nativas (`router-select.mts`, perfil aislado)

- Exención **explícita y acotada** `EXECUTOR_NATIVE_PROVIDERS = {opencode-go,
  opencode}` en `evaluateEligibility`: solo motor `opencode`, solo esos
  proveedores (verificados en el catálogo del ejecutor, 420 líneas). Se exime
  únicamente el `connection_ref`/credencial de gateway; `enabled=false` sigue
  bloqueando (interruptor del propietario) y el modelo debe estar activo.
  Jamás `harness:any` ni selección por el motor claude.
- El bucle de contingencia OpenCode existente (guardia + reserva + máquina de
  estados de envío) ya recorría candidatos: con la exención, las rutas
  verificadas entran de verdad. Pago/Groq/NVIDIA siguen bloqueados por sus
  reglas (clase/harness/estado), sin cambios.
- Aprovisionamiento del perfil aislado (`prepareFactoryOpenCodeEnvironment`):
  copia al `auth.json` del perfil (0600) solo las entradas del almacén del
  anfitrión para la lista permitida `FACTORY_OPENCODE_AUTH_PROVIDERS`
  (defecto `opencode-go,opencode,openrouter`); los valores jamás se registran.
  Sin almacén anfitrión es un no-op honesto (el ejecutor falla por candidato y
  la contingencia avanza).
- Datos de la propuesta (solo rutas verificadas): `opencode-go`
  `enabled=true`, `connectionRef=executor:opencode-go`, sus 4 Flash `active`;
  `opencode` `enabled=true`, `connectionRef=executor:opencode`, sus 4 gratuitos
  `active`. `deepseek-v4-pro` (coste desconocido) sigue deshabilitado.

Pruebas: `test_contingency_opencode_executor_native_route`,
`test_contingency_executor_profile_auth_provisioning`.

## §3 Coordinador automático (`scripts/factory-claude.sh`)

- Disponibilidad por **catálogo, sin inferencia**: Go `GET /v1/models` (la
  inferencia de 1 token queda solo tras `FACTORY_COORDINATOR_PROBE_INFERENCE=1`
  explícito), OpenRouter catálogo público con precio 0/0 verificado, LM Studio
  `GET /v1/models`. Caché 1 h sin secretos (`coordinator-probe-<ruta>.json`).
- OpenRouter: `--settings` **temporal 0600** en el estado con solo la clave
  OpenRouter (el env de `~/.claude/settings.json` tiene precedencia sobre el
  shell: exportarla no bastaba y arriesgaba enviar la credencial Go a
  OpenRouter). La sesión corre como proceso hijo y el temporal se borra al
  terminar. Go no lleva clave en el archivo (se hereda la sesión global).
- Sin ruta disponible: diagnóstico por ruta (http/nota de la caché) y salida
  sin iniciar sesión. Omisión explícita: `FACTORY_COORDINATOR_SKIP_PROBE=1`.

Pruebas: `test_coordinator_openrouter_temp_settings_and_none_available`,
`test_rc9_coordinator_auto_go_and_fallback` (sondeo Go con **cero** POSTs).

## §4 `factory-claude start` integrado

Orden: perfil → coordinador → proveedores/modelos del gateway derivados del
registro persistido (`enabled` + `connection_ref` + `harness=claude` + modelos
activos; `FACTORY_GATEWAY_PROVIDERS/MODELS` expresos siguen mandando) →
gateway (huella anti-reutilización intacta) → activación → resumen (perfil
efectivo, coordinador, proveedores/modelos y su fuente) → sesión como hijo con
limpieza del temporal. Sin coordinador no arranca ni el gateway.

## §5 Limpieza de pruebas

`test_rc9_coordinator_auto_go_and_fallback` cierra su servidor con
`shutdown()` + `server_close()` (sin `ResourceWarning`).

## §6 Propuesta regenerada (preview; canonical intacto)

- `configHash=2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c` (sin cambio)
- `proposalHash=426066e7de4f52403bb6d812426063f30502ef57a302e50b70c26edbca589e7c`

Aplicación (solo terminal humana del propietario):

```
python3 native/models.py import --state-dir ~/.local/state/factory-gateway \
  --file ~/.local/state/factory-gateway/proposals/model-proposal-economico-definitivo.json \
  --apply --expect-hash 2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c \
  --expect-proposal-hash 426066e7de4f52403bb6d812426063f30502ef57a302e50b70c26edbca589e7c
```

## Verificación y límites honestos

- `test_pilot`: **82/82** (78 previos + 4 nuevos de este cierre y actualizaciones
  de fixtures a sondeo por catálogo). Control-center: build + 22/22 tests de
  orquestación.
- Sigue pendiente, sin declarar: verificación de herramientas Go-Claude
  (`toolsVerified=false` hasta que la cuota semanal Go se reponga y el
  propietario la verifique), inferencia real del ejecutor OpenCode de extremo
  a extremo (requiere cuota Go disponible), y la certificación integral.

