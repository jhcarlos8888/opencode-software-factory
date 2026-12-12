# Misión II — Fase I (correcciones de auditoría) y Fase II (proveedores reales)

Rama `master`. Commits: `469e60d` (I.1/I.2/I.3/I.5), `51e9602` (I.4/I.7),
`48c3ee5` (I.6) + este documento. Suite nativa 51/51, `provision-provider-secrets`
8/8, plugin validate ×2 PASS tras cada incremento. **No es certificación
integral**: benchmark (IV), E2E (V), instalación/UX (VI) y ASE (VII) pendientes.

## Fase I — correcciones

### I.1 Identidad modelo auténtica (ambos protocolos, streaming incluido)
El gateway bufferiza la respuesta completa (acotada, con deadline activo) y
valida la identidad OBSERVADA antes de entregar nada al cliente:
`identityMatchesAttempt` acepta solo el upstream exacto o `provider/upstream`;
jamás fabrica desde `requested`. En OpenAI el campo `model` entregado es el
observado. El adaptador exige `subtype==="success" && !is_error` y registra
`observedModelIds` por turno; delegate/audit validan que TODA identidad
observada pertenezca al conjunto autorizado de la credencial (la contingencia
autorizada es válida; un modelo fuera del conjunto invalida el éxito).
Regresiones: mismatch Anthropic, mismatch OpenAI, identidad ausente ⇒ 502.

### I.2 Consumo autoritativo
Uso desconocido ⇒ error 502 + reserva `settled_unknown`, jamás 0/0 (en streaming
OpenAI se pide `stream_options.include_usage`). Se contabilizan tokens de
caché. El consumo autoritativo para declarar éxito es el de las reservas del
gateway por credencial (`gatewayCredentialUsage`, incluye auxiliares): cualquier
`settled_unknown` invalida el éxito aunque el SDK reporte `success`.

### I.3 Presupuesto por credencial vinculante atómicamente
Política persistida en `gateway_credentials.policy_json` (columnas nombradas):
`maxTokens`, `allowedModels`, clasificación de datos, privacidad y modalidad.
El gateway intersecta la cadena con el conjunto autorizado, aplica techos de
clasificación/privacidad y reserva EN UNA TRANSACCIÓN (prefijo ∩ credencial
acumulada ∩ caudal del slot). `issueGatewayCredential(...,policy)`,
`revokeGatewayCredential`/`revokeGatewayCredentialsForRun`,
CLI `native/models.py` con `--max-tokens/--models/...`. Regresión: segundo
request sobre el techo ⇒ rechazado por la credencial aunque el prefijo tenga saldo.

### I.4 Sandbox obligatorio en ruta Claude real
bwrap: binds validados canónicos (sin `/` en destino, prefijos administrativos
prohibidos, sin solape proyecto↔executor), RO adaptador + ejecutable Claude,
secretos por archivo `.factory-env` 0600 interno (NUNCA en argv `--setenv`,
visible en `/proc/cmdline`), scratch eliminado en `finally`, IDs de grant con
formato estricto. Sin grant vigente la ruta real se bloquea salvo
reconocimiento explícito del operador
(`FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL=1`);
`FACTORY_NATIVE_CLAUDE_SANDBOX_STRICT_NETWORK=1` bloquea siempre.
`network=loopback-only` NO se presenta como aislamiento (sigue habiendo
egress del proceso anfitrión): el estado real es "sin sandbox" o "bwrap con
binds". Muerte con el padre: `die-with-parent` en bwrap; el subproceso se
mata por grupo en cancelación/timeout.

### I.5 Timeout y errores upstream
Deadline activo durante la lectura acotada del cuerpo de error; extracto
estructurado y redactado (`code/type/message`, sin secretos ni ids de org):
`structuredUpstreamError`, extracción acotada y saneada.

### I.6 Aprovisionamiento de secretos (script reescrito)
Lista cerrada de variables (OPENROUTER/GROQ/NVIDIA/OPENCODE_GO +
`FACTORY_PROVIDER_KEY_APMIX` conservada pero DESHABILITADA: proveedor no
identificado, jamás registrada ni transmitida). Duplicados y metacaracteres de
shell rechazados sin filtrar valores; etiquetas sin mapeo ⇒ rechazo (sin slug
inventado); destino dentro del repo, symlinks en componentes, propietario
distinto o permisos no aplicables ⇒ rechazo; escritura atómica
`mkstemp`+fsync+`replace` (dir 700, archivo 600 verificados). Sin evaluación
de shell jamás. 8/8 tests sintéticos.

### I.7 Ciclo de vida de auditoría
Modalidad por artefacto del runtime (nunca por prefijo de runId); cualquier
contrato contamina la modalidad a `contract-test`. Presupuestos finitos
(`Number.isSafeInteger` ≤ 10M). Cancelación propagada a las invocaciones
Claude (poll 200 ms + AbortSignal). La ejecución `auditgw-<runId>` se cierra
y sus credenciales se revocan por run en `finally`. La remediación Claude
permanece explícitamente bloqueada fuera de contrato.

## Fase II — proveedores (verificación real acotada, estado efímero aislado)

### OpenRouter — RE-ACEPTADO bajo los controles nuevos
Precio `0/0` reverificado en vivo en el catálogo público antes de inferencia.
Delegado `architect` vía ClADC CLI → gateway: identidades observadas
`openrouter/meta/muse-ember-1.1:free` y sin prefijo (ambas autorizadas),
3 reservas `settled`, credencial revocada, `effectiveModelId` correcto.
Nota honesta: el gateway reportó input 0/output 1043 tal como lo reportó el
proveedor (el CLI agregaba más entrada); se registra lo reportado por el
upstream, sin fabricar. **Elegible** (gratuito verificado, identidad y uso
reconciliables) para tareas públicas acotadas.

### Groq — transporte y tools OK; NO elegible como primario en free
Catálogo e inferencia vía Node OK (`gpt-oss-20b`, `gpt-oss-120b`): turnos
principales con tools correctos (identidad y uso reconciliables en esos
requests). PERO: (a) TPM free muy bajo — 429 `rate_limit_exceeded` tras pocos
requests (cooldown aplicado correctamente); (b) el CLI de Claude dispara
requests auxiliares concurrentes que Groq deja `response-incomplete` o el
CLI cancela (`client-cancelled` ⇒ `settled_unknown`), y bajo la política
estricta eso invalida la delegación completa. Conclusión: Groq queda
**deshabilitado como proveedor del motor Claude** hasta disponer de cuota
suficiente y una vía sin auxiliares incompatibles (p. ej. motor OpenCode).
No se declara éxito alguno de esos intentos.

### NVIDIA — términos verificados: NO habilitado
Los términos oficiales (NVIDIA API Trial Terms / API catalog terms,
verificados vía web el 2026-12-12): el acceso gratuito del Developer Program
es para exploración/evaluación; producción y uso comercial prohibidos en el
free tier, con créditos de prueba que se descuentan por uso y posible paso a
metering. Precio no verificable como gratuito permanente ⇒ **no se infiere**
y no se registra como proveedor productivo. La clave aprovisionada se conserva
(aprovisionar ≠ autorizar inferencia).

### OpenCode Go — mecanismo oficial: ledger local de reservas
Sin API pública de cuota verificada: el mecanismo oficial de control es el
ledger FAMR (`models.py quota-view` sobre el estado instalado). No se usa Go
como upstream. No existe aún un estado FAMR canónico instalado en la máquina
(todas las ejecuciones reales fueron contra BD efímeras aisladas): instalarlo
es la Fase VI.

### LM Studio — inactivo
`127.0.0.1:1234` no escucha (verificado). Sigue bloqueado por disponibilidad.

## Errores exactos observados (Groq free)
`429 {"code":"rate_limit_exceeded","type":"tokens","message":"Rate limit reached for model openai/gpt-oss-20b … (TPM): Limit 80…"}` (extracto acotado; ids de organización redactados tras el hallazgo).

## Pendiente (no certificado)
Fase III contingencia avanzada (tests 401/403/404/429/5xx/timeout/stream
parcial sin reintentos post-envío), Fase IV benchmark ligero reproducible,
Fase V E2E sintético, Fase VI instalación/UX y estado canónico, Fase VII ASE
(solo si el núcleo se certifica). Remediación Claude bloqueada explícita.
