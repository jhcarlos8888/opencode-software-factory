# Fase B — Delegación Claude productiva vía gateway FAMR (+ estado C–H)

Fecha: 2026-12-12. Commits: `683147b` (ruta productiva), `822b22f` (secretos), `bc6f170` (fix gateway/tool-search). HEAD verificado contra `origin/master` tras cada push.

Modalidades (no mezclar): **contrato** = módulo/harness de prueba explícito;
**sintético** = gateway local + upstream falso + CLI/SDK reales sin gasto;
**real** = proveedor externo con precio verificado. La certificación
productiva integral sigue **pendiente** (ver §5).

## 1. Ruta Claude real (delegate)

`run_delegation` con especialista `claude` en el roster:

1. **Contrato** (sin cambios de semántica): solo con
   `FACTORY_NATIVE_CLAUDE_CONTRACT=1` + `FACTORY_NATIVE_CLAUDE_QUERY_MODULE`
   explícitos del operador. Sus resultados jamás son evidencia productiva.
2. **Real** (nueva): solo con `FACTORY_NATIVE_CLAUDE_REAL=1` fijado por el
   operador en el entorno del proceso Claude Code (los MCP heredan ese
   entorno; `.mcp.json` solo fija `FACTORY_STATE_DIR`). Gates adicionales,
   todos fail-closed y ninguno aceptable por argumento del modelo:
   - `FACTORY_NATIVE_CLAUDE_GATEWAY_URL` loopback HTTP válido (sin
     credenciales ni query). Sin gateway no hay ruta SDK: la ruta directa
     con credenciales generales del entorno quedó **eliminada** del adaptador.
   - `FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS` entero positivo ≤ tope persistido
     del pref FAMR del especialista (un pref sin presupuesto positivo bloquea).
   - Sin módulo de contrato configurado (un contrato jamás se reetiqueta real).
   - Proyecto registrado == cwd real; sin solape proyecto ↔ estado
     administrativo aislado (ni contención en ningún sentido).
   - Guardia FAMR del modelo exacto del snapshot (`record:false`).
   - Reclamo atómico del agente (`queued→running`); duplicados rechazados.
   - Timeout (`FACTORY_NATIVE_CLAUDE_TIMEOUT_MS`, 1s–600s) + cancelación por
     poll del ledger (AbortSignal → muerte del hijo).
   - Con `FACTORY_SANDBOX_BWRAP=1`: grant humano vigente `ro`, `network=none`
     bloquea (incompatible con el gateway loopback del host; nunca se finge
     aislamiento), hijo confinado con binds RO del adaptador.

**Reserva única**: el delegador valida sin reservar; el gateway reserva por
petición Messages y liquida contra el mismo pref. Sin doble reserva.

**Credencial efímera**: por invocación, `issueGatewayCredential` guarda solo
el SHA-256 (agente+run+thread); el token viaja únicamente en el env del hijo
(`ANTHROPIC_API_KEY`) y se revoca al terminar (TTL timeout+60s como barrera).

**Identidad**: `modelIdentityMatches` acepta el id exacto FAMR o el id
upstream sin prefijo de proveedor (lo que devuelve el passthrough Anthropic);
cualquier otra identidad (incl. ausente) bloquea. Herramientas observadas
fuera de `Read/Grep/Glob/LS` rechazan el resultado. Consumo desconocido ⇒
fallo conservador (el gateway ya liquidó `settled_unknown`; no se reintenta).

**Adaptador SDK**: entorno del CLI explícito por lista blanca (sin claves de
proveedor), `settingSources:[]`, `skills:[]`, `plan` (read-only) / `dontAsk`,
`maxTurns:25`, agregación de uso multiturno (manda el `result`), timeout
propio, y `ENABLE_TOOL_SEARCH=false` (ver §3). El ejecutable Claude se
resuelve por `FACTORY_CLAUDE_CODE_EXECUTABLE`, PATH o `~/.local/bin/claude`
(el binario nativo del SDK no viaja en el bundle de esbuild).

**Auditoría (audit.mts)**: la rama Claude ya no invoca el SDK en proceso con
credenciales ambientales. Orden: módulo de contrato explícito (en proceso,
etiquetado contrato) → subproceso vía gateway con execution run de identidad
de la auditoría + credencial por invocación → fail-closed
`claude_gateway_required`. Con binario de contrato OpenCode y sin módulo
Claude se conserva la semántica histórica (doble de contrato). La
remediación focalizada con verificadores Claude sigue fail-closed sin
contrato (limitación registrada en `08-…md`).

## 2. Evidencia

| Nivel | Qué | Resultado |
|---|---|---|
| Suite nativa | `python3 native/test_pilot.py` | **48/48 OK**, 0 ResourceWarning (conexiones SQLite de tests ahora cierran vía `_conn`) |
| Contrato | gates negativos, normalización, mismatch, uso desconocido, duplicados | OK (tests dedicados) |
| Sintético | SDK+CLI reales → gateway local → upstream Anthropic falso | OK: identidad normalizada, reservas del gateway liquidadas, credencial revocada |
| Real | delegado `architect` → CLI → gateway → **OpenRouter `meta/muse-ember-1.1:free`** | **OK**: precio verificado en vivo `0/0` (catálogo, 2026-12-12), 3 peticiones `settled`, identidad observada correcta, credencial revocada, `usageKnown` (3.246 in / 655 out agregados del CLI). Proyecto sintético, datos públicos |
| Real (transporte) | Groq `openai/gpt-oss-20b`, 16 tokens máx vía Node | HTTP 200, modelo correcto (transporte; sin tools) |
| Backend | `npm run verify` (control-center) | exit 0 (orquestación, typecheck, security:audit, py_compile, verify-factory, diff --check) |
| Plugin | `claude plugin validate … --strict` ×2 | PASS |

## 3. Hallazgos de protocolo (Fase C/D)

- **OpenRouter + Claude Code**: la carga diferida de herramientas
  (`tool_search`/`defer_loading`) es rechazada con 400 por gateways no
  Anthropic («At least one tool must have defer_loading=false…»).
  `ENABLE_TOOL_SEARCH=false` en el env del hijo lo resuelve (todas las
  herramientas autorizadas cargan upfront). El gateway ahora registra un
  extracto acotado y redactado del error upstream en `router_attempts`
  (`upstreamError`) — antes se descartaba y el 400 era indiagnóstico.
- **Groq 403 explicado**: Cloudflare Error 1010 (`browser_signature_banned`)
  bloquea la huella TLS de Python/urllib **antes** de la autenticación de
  Groq (ocurre incluso sin clave). Vía Node fetch: HTTP 200 y los tres
  candidatos del propietario presentes en su catálogo (11 modelos):
  `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`.
  El gateway es Node ⇒ el camino productivo no sufre el 403 de urllib.
- **NVIDIA**: catálogo accesible (33 modelos). IDs exactos vigentes:
  `moonshotai/kimi-k3.1-pro`, `z-ai/glm-5.3-flash`,
  `nvidia/nemotron-3-ultra-550b-a55b`, `nvidia/nemotron-3.5-lightning-30b-a3b`,
  `stepfun-ai/step-5-preview`, `minimaxai/minimax-m3.1-flash`.
  Inferencia **no** verificada; condiciones de evaluación/privacidad sin
  revisar ⇒ ningún registro debe habilitarlos aún.
- **LM Studio**: `127.0.0.1:1234` no responde (sin servidor) ⇒ no elegible
  hasta que el operador lo levante; no confundir registro con disponibilidad.
- **OpenCode Go/Free**: sin cambios en esta sesión. La cuota Go se verifica
  por el registro FAMR (cuota fresca ≤30d + `additionalBillingBlocked`);
  `opencode/` sigue denegado como upstream de Claude Code en el gateway.

## 4. Secretos (§5)

`scripts/provision-provider-secrets.py` (canal del operador): lee
`~/Downloads/Keys.txt` (parejas etiqueta/clave o `KEY=valor`) y escribe
`~/.config/software-factory/secrets/providers.env` (700/600, sin sobrescribir
sin `--force`). Jamás imprime valores. Resultado en esta sesión: 4 claves
aprovisionadas (`OPENROUTER_API_KEY`, `GROQ_API_KEY`, `NVIDIA_API_KEY` y una
cuarta sin mapear asumida ⇒ `FACTORY_PROVIDER_KEY_APMIX`; asígnale nombre real
con `--map <prefijo>=<ENV>` si corresponde). Las referencias en FAMR son
`env:<NOMBRE>`; el gateway resuelve el valor solo en su proceso
(`FACTORY_GATEWAY_KEYENV_<P>`). El archivo origen no se modificó. Tests: 4/4.

## 5. Estado por fase y certificación (honesto)

| Fase | Estado |
|---|---|
| A Auditoría/línea base | Hecha: HEAD==origin, 45→48 tests, ResourceWarnings corregidos |
| B Claude real | **Implementada y verificada** (contrato + sintético + 1 ejecución real gratuita acotada). Certificación integral: NO |
| C Multiproveedor | Parcial: OpenRouter verificado (precio 0, tools, inferencia real 1 caso); Groq transporte+catálogo Node OK, inferencia mínima OK, **tools vía gateway pendientes**; NVIDIA catálogo OK/inferencia NO; LM Studio inactivo; Go/Free sin tocar |
| D Contingencia | Núcleo existente (guard/select/gateway con cooldowns, máquina de envío, settled_unknown) + extracto de error upstream. Sin cambios de política; la evidencia real de failover pre-respuesta es de contrato/sintético |
| E Benchmark | **No ejecutado** (sin benchmarks reales que declarar). Batería definida abajo; ejecutar con presupuestos por modelo antes de cambiar asignaciones |
| F Certificación integral | Parcial sintética (suite + §2). Proyecto sintético E2E completo y certificación por componente: **NO CERTIFICADO** — faltan batería real por proveedor/motor y escenarios negativos con proveedor real |
| G Instalación/UX | Plugin validado; comandos corregidos donde describían fases superadas. Instalación marketplace real: sigue siendo acción del operador (no automatizada) |
| H ASE | Sin iniciar (condición: núcleo certificado). Backlog en `06-…md` |

### Batería de benchmark (Fase E, lista para ejecutar con autorización)

Tareas sintéticas idénticas por modelo (proyecto fixture con test roto,
función a implementar, lectura de repositorio, refactor acotado, test nuevo,
análisis de seguridad, respuesta con Read/Edit/Bash/MCP según perfil).
Métricas por ejecución: modelo pedido/observado, proveedor, motor, tokens
in/out/cache (si el proveedor los reporta), tiempo, nº de peticiones al
gateway (el CLI hace peticiones auxiliares: contarlas), herramientas
ejecutadas, resultado funcional verificable, coste conocido/desconocido.
Ponderación: 35% corrección, 20% comprensión, 20% herramientas, 15% tokens,
10% latencia/estabilidad; precio/privacidad/autorización son excluyentes.
Candidatos de partida (tras verificar precio en vivo): OpenRouter
`meta/muse-ember-1.1:free`; Groq `openai/gpt-oss-120b|20b`, `qwen/qwen3.8-27b`;
NVIDIA (solo si sus condiciones lo permiten); asignación Go existente como
referencia. No se modifican asignaciones productivas con resultados parciales.

## 6. Operación (resumen)

Arranque del gateway (operador, valores desde `providers.env` en el entorno
del proceso gateway — p. ej. `set -a; . ~/.config/software-factory/secrets/providers.env`):

```bash
FACTORY_GATEWAY_PORT=0 FACTORY_GATEWAY_TOKEN=<token-del-operador> \
FACTORY_GATEWAY_STATE_DIR=<estado-aislado> FACTORY_GATEWAY_REQUIRE_REGISTRY=1 \
FACTORY_GATEWAY_PROVIDERS=openrouter \
FACTORY_GATEWAY_UPSTREAM_OPENROUTER=https://openrouter.ai/api/v1 \
FACTORY_GATEWAY_PROTOCOL_OPENROUTER=anthropic \
FACTORY_GATEWAY_KEYENV_OPENROUTER=OPENROUTER_API_KEY \
FACTORY_GATEWAY_MODELS=openrouter/meta/muse-ember-1.1:free \
node native/dist/factory/runtime/gateway.mjs
```

Delegación Claude (operador, en el shell que lanza Claude Code):
`FACTORY_NATIVE_CLAUDE_REAL=1 FACTORY_NATIVE_CLAUDE_GATEWAY_URL=http://127.0.0.1:<puerto> FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS=<tope<=pref>`.

Rollback: quitar esas variables (la ruta vuelve a bloqueada/contrato); el
servicio `factory-control-center.service` no se tocó en ninguna fase.
