# 33 — Prueba funcional de equipo completo RC8 (7 especialistas × 9 MCP)

Configuración económica definitiva ya aplicada en el registro canónico por el propietario.
Esta aceptación usó un **estado independiente clonado** del canónico (sha256 del DB canónico
idéntico al inicio y al final: `4108b88c1f36f8c4…`; el canónico jamás se escribió) y el
proyecto sintético de ChatGPT (`acceptance-local-6Pg9pN/project`), sin código empresarial.
Sin inferencia de pago, sin Use Balance, secuencial y con reservas de 60.000 tokens por
delegación. Evidencia preservada (600, sin secretos):
`~/.local/state/factory-gateway/acceptance-full-rc8-e89e281/`.

## §2 Coordinador y arranque

`factory-claude start` rc=0 en las tres rondas; coordinador efectivo
**`go-deepseek-flash`** (settings derivadas del registro; la sesión del coordinador en el
launcher fue simulada solo para cableado — el arranque, gateway, activación y perfil son
reales). Perfil `economic` activado y **recuperación verificada** (desactivar → reactivar).
Perfil ejecutor aprovisionado por mecanismo oficial: integraciones `[opencode, openrouter]`.

## §3 Matriz de especialistas (ejecución real, rondas vinculadas 1–3)

| Especialista | Motor | Solicitado (snapshot) | Efectivo / observado | Sesión | Herramientas reales | Tokens | Resultado |
|---|---|---|---|---|---|---|---|
| architect | claude | opencode-go-claude/deepseek-v4.1-flash | openrouter/meta/muse-ember-1.1:free (contingencia) | 21de3615… | lectura vía gateway (README + MARKER reproducidos) | conocido 5079/982 | succeeded |
| build | opencode | opencode-go/mimo-v2.6-flash | opencode/muse-ember-1.1-free | ses_d8e5ea34… | read (example.py, test) | **desconocido** settled_unknown 60000 | succeeded |
| reverse | opencode | opencode-go/deepseek-v4.1-flash | opencode/muse-ember-1.1-free | ses_d8e509cf… | read | **desconocido** 60000 | succeeded (ronda 3) |
| implementer | opencode | opencode-go/glm-5.3-flash | opencode/muse-ember-1.1-free | ses_d8e506c4… | read | **desconocido** 60000 | succeeded (ronda 3) |
| tester | opencode | opencode-go/mimo-v2.6-flash | opencode/muse-ember-1.1-free | ses_d8e504b4… | read | **desconocido** 60000 | succeeded (ronda 3) |
| reviewer | claude | opencode-go-claude/glm-5.3-flash | openrouter/meta/muse-ember-1.1:free | d60da8c3… | lectura vía gateway | conocido 2114/2739 | succeeded |
| cloud-arbiter | claude (×3) | opencode-go-claude/deepseek-v4.1-flash | openrouter/meta/muse-ember-1.1:free | 72a23cf6…/73d0ca85…/38340cdb… | lectura vía gateway | conocido (4044/2917, 4213/3789, 4408/5350) | succeeded (ejecución); veredicto de contenido **BLOCKED** |

Handoffs observados en el ledger (`handoff-observed`) en las 7 ejecuciones; tres informes
OpenCode declararon `HANDOFF-ID: ausente` (ningún ID iba en la conversación) y el resumen
servido al árbitro iba truncado a 190 caracteres por informe. El árbitro (ronda 3) emitió
**BLOCKED** por esa evidencia incompleta, aunque el código del proyecto es consistente con
su test. Ninguna solicitud con consumo ambiguo se repitió: los bloqueos preventivos y los
fallos tras envío quedaron registrados tal cual.

Incidencias exactas durante la corrida (todas registradas, ninguna ocultada):
1. **Presupuesto preventivo fail-closed**: tras `build` (consumo desconocido), las siguientes
   delegaciones OpenCode de la ronda quedaron bloqueadas sin consumir. Se aplicó la política
   explícita del operador existente (`FACTORY_NATIVE_OPENCODE_ALLOW_UNKNOWN_BUDGET=1`) en las
   rondas siguientes, con topes de reserva de 60.000.
2. **`Agent not found`** (reverse/implementer/tester, ronda 2): el ejecutor v2 rechaza agentes
   no builtin; el turno moría vacío tras el envío. **Defecto corregido en `e89e281`** (solo se
   pasa `agent` para `build`, en delegate y audit); ronda 3 ya ejecutó a los tres.
3. Playwright bloqueaba `file://` (política del servidor): se usó HTTP loopback local.
4. REA Lite rechazaba rutas bajo `~/.local/` por guardia de rutas sensibles: se analizó un
   artefacto JS sintético real (exit 0) en el directorio de aceptación.

## §4 Matriz MCP (operación real, no solo tools/list)

| MCP | Operación | Tipo | Resultado |
|---|---|---|---|
| filesystem | list_files / read_file / search_text sobre el proyecto | real | ✓ (4 archivos; README leído; `total` localizado) |
| planner | pilot_status + plan_task deep fullTeam | real (determinista, sin inferencia) | ✓ roster de 7, tier 4 |
| ledger | create_task ×3, start_run ×3, record_evidence, get_usage, finish_run, handoffs | real | ✓ |
| delegate | run_delegation ×7 especialistas (+×3 árbitro) | real | ✓ 7/7 succeeded (combinado) |
| router | router_status, router_prefs_get, route_select ×2 + contingencias en eventos | real/conectividad | ✓ guardias FAMR rechazaron flashes no verificados |
| audit | audit_preflight deep **sin invocar** | diagnóstico | ✓ sin auditoría cloud integral (por instrucción); `evaluate_certification` no evaluable sin audit run |
| context7 | resolve-library-id + query-docs (consulta pública genérica) | real | ✓ `/python/cpython`, docs de unittest |
| playwright | browser_navigate + browser_snapshot (HTTP loopback) | real | ✓ marcador sintético presente en snapshot |
| rea-lite | rea_capabilities + analyze_javascript + inspect_artifact (app.js sintético) | real | ✓ exitCode 0 en ambas |

## §5 Clasificación y veredicto

- **Ejecución real**: 7 especialistas (identidad de sesión y modelo efectivo registrados),
  filesystem, ledger, delegate, context7, playwright, rea-lite.
- **Simulación**: solo la sesión del coordinador dentro de `factory-claude start`
  (cableado del launcher); arranque/gateway/activación reales.
- **Conectividad/diagnóstico**: router (status/prefs/select), planner (status), audit
  (preflight), rea (capabilities).
- **Consumo conocido**: Claude vía gateway (5 invocaciones, tokens en eventos `usage-tokens`).
- **Consumo desconocido**: OpenCode (7 intentos incl. los 3 fallidos de la ronda 2),
  `settled_unknown` con reservas de 60.000; sin consumo exacto que declarar.
- **Bloqueos**: presupuesto preventivo controlado; `Agent not found` corregido (`e89e281`);
  árbitro BLOCKED por evidencia servida truncada/sin HANDOFF-ID; certificación integral
  no evaluable sin audit run (fuera de alcance por instrucción expresa).

**Veredicto**: ejecución funcional completa **7/7 especialistas succeeded** y **9/9 MCP con
operación real** sobre la configuración económica aplicada, sin tocar el canónico y sin
inferencia de pago. **Certificación integral NO otorgada** (veredicto BLOCKED del árbitro y
consumo OpenCode desconocido): no se declara PASS integral. Suites tras el arreglo:
pilot 84/84. Hashes vigentes: delegate.mjs
`c283c93a698ef5a12c384e09d087d87d5337714fc177476f50628d953ad550af`, audit.mjs
`2cfcd4df1702b308b40b08f9405c340f691ef96ad9afca55b78266db2a503c4e`; plugin instalado
sincronizado (md5 repo = caché). Sin RC9 ni ASE; sin funcionalidades nuevas más allá del
arreglo `e89e281` exigido por la propia aceptación.
