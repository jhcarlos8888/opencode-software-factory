# Misión II — Fases III–VII (contingencia, benchmark, E2E, instalación, ASE)

Complemento de `14-fase-i-ii.md`. Suite nativa: 52/52 (nueva regresión Fase III).

## Fase III — Contingencia avanzada VERIFICADO POR CONTRATO SINTÉTICO
`test_phaseIII_contingency_matrix` (gateway real + upstreams stub locales con
contadores de hits):
- 401/403/404/429 del primario ⇒ contingencia `nvidia/ok-model` responde 200;
  exactamente 1 hit por proveedor (sin reintentos del mismo).
- 429 siembra cooldown de proveedor en el registro; el siguiente request a ese
  proveedor se rechaza (403) SIN invocar el upstream; al expirar, recupera.
- 500 (ambiguo: pudo consumir) ⇒ error al cliente 502 `http_5xx`, SIN
  contingencia ni reintento.
- Stream parcial truncado ⇒ error, SIN segundo proveedor, intento
  `response-incomplete` registrado.
- Timeout tras enviar ⇒ ya cubierto por `test_famr_gateway_budgets_and_fallbacks`
  (504 sin fallback, `timeout-unknown`, `settled_unknown`).
- Cadena agotada (ambos 404) ⇒ error con intentos registrados de ambos.
Sin evidencia real de failover contra proveedor real (la disponibilidad de
contingencias reales elegibles depende de la Fase II: solo OpenRouter está
habilitado; una cadena real de dos proveedores verificados no existe hoy).

## Fase IV — Benchmark ligero ejecutado (1 proveedor elegible, 3 tareas)
Batería reducida de la definida en `13-…md` §5 (solo lectura/comprensión/análisis,
apto para `architect` read-only), proyecto sintético, estado efímero, precio
`0/0` reverificado en vivo antes de cada ejecución, identidad y uso reconciliados
por el gateway en los 3 casos:

| Tarea | Resultado | Segundos | Tokens out (gateway) | Requests gateway |
|---|---|---|---|---|
| lectura (marker exacto) | ✅ | 6.5 | 1319 | reconciliados (sin unknown) |
| comprensión (suma 7+8+15+22) | ✅ | 10.0 | 2277 | reconciliados |
| análisis (excepción en codigo.py) | ✅ | 8.0 | 2091 | reconciliados |

Proveedor/modelo: OpenRouter `meta/muse-ember-1.1:free` vía motor Claude.
Groq excluido por la Fase II (TPM free + auxiliares no reconciliables); NVIDIA
excluido por términos (solo evaluación). **No es benchmark multiproveedor ni
certificación**: falta batería con tareas de escritura entre proveedores
elegibles y ponderación completa.

## Fase V — E2E sintético PARCIAL
`test_orchestrated_flow` + `test_remediation_cycle` +
`test_real_audit_route_and_certifier` (OK): coordinador → delegación →
auditoría → certificación determinista sobre proyecto sintético con motores
de contrato/simulados. Un E2E completo con proveedor real (escritura +
remediación) sigue pendiente: la remediación Claude está bloqueada explícita
y solo OpenRouter es elegible.

## Fase VI — Instalación/UX parcial
- Estado FAMR canónico instalado en `~/.local/state/factory-gateway` (0700):
  inicializado por sesión del ledger; proveedores registrados por la vía
  humana de `models.py` (preview + doble hash + apply): **openrouter**
  habilitado (free verificado, tools verificadas en Fase II) y **groq**
  deshabilitado con el motivo en su nombre visible. NVIDIA no registrado.
  Pref `architect` free-only con presupuesto. Verificable con
  `models.py quota-view --state-dir ~/.local/state/factory-gateway`.
- Launcher `scripts/run-factory-gateway.sh`: exige token del operador,
  estado inicializado y secretos 600; verificado en vivo (healthz OK,
  registro sqlite, request sin credencial de ejecución rechazado fail-closed).
- Instalación marketplace del plugin y asignaciones para el resto de
  especialistas: acción del operador (no automatizada aquí); el servicio
  original (`factory-control-center.service`) quedó intacto.

## Fase VII — ASE BLOQUEADA
La condición de entrada (núcleo certificado) no se cumple: falta failover real
entre dos proveedores elegibles, benchmark de escritura multiproveedor, E2E
real completo y remediación Claude. ASE no se inicia.

## Certificación integral: NO LOGRADA
Implementado y verificado por contrato/sintético: identidad, uso, presupuesto
por credencial, sandbox, contingencia sintética, benchmark ligero real de un
proveedor, estado canónico + launcher. Pendiente para certificar: segunda
vía real elegible (cuota Groq suficiente o términos NVIDIA compatibles, o
LM Studio encendido y evaluado), E2E real con escritura/remediación,
instalación marketplace realizada por el operador.
