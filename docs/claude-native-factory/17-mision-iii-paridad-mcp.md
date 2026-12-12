# Misión III (adicional) — Paridad MCP: Context7, Playwright y REA

Fecha de evidencia: 2026-12-12. Inventario contra `opencode.json` original
(intacto, sin tocar): declaraba `rea` (local, `rea-agents@6.4.0`), `context7`
(remoto) y `playwright` (local) más `factory_filesystem`. El plugin nativo
partía con 6 MCP internos. Este documento registra qué se integró, qué se
verificó con evidencia real y qué quedó como frontera honesta.

## Inventario y diagnóstico (capacidades perdidas en la migración)

| Capacidad original | Estado al inicio de esta misión | Diagnóstico |
| --- | --- | --- |
| Context7 (docs de librerías) | ausente del plugin | servidor remoto oficial alcanzable (v4.9.9, 2 herramientas) |
| Playwright MCP | ausente del plugin | Chromium cacheado en el host; el binario por defecto (`chrome`) no existe: hace falta `--executable-path` como en el original |
| REA (170 herramientas) | ausente; skill y CLI instalados (`rea` 6.4.0, `rea mcp doctor` healthy) | esquemas medidos: **1.954.683 bytes ≈ 488.671 tokens estimados** — inviable como MCP base |
| Skills (16) | preservadas en el paquete | `reverse-engineer-anything` operativa vía CLI |

Medición de coste de esquemas (bytes JSON de `tools/list` ÷ 4):
Context7 5.955 B (~1.489 tok, 2 herramientas) · Playwright 18.466 B
(~4.617 tok, 24) · REA 1.954.683 B (~488.671 tok, 170). Baseline de sesión
real del plugin: 6 servidores conectados, 66 herramientas totales (43 de la
fábrica). **Tool-search diferido: no reactivado** (sigue `ENABLE_TOOL_SEARCH=false`
en hijos delegados; OpenRouter lo rechaza, verificado en Misión II).

## Integración por servidor

### Context7 — CERTIFICADO en coordinador y subagentes
- Manifiesto `native/plugin/.mcp.json`: servidor `http` oficial
  `https://mcp.context7.com/mcp` (mismo endpoint que el original; sin API key).
- Herramientas proporcionales (`tools:` de cada agente): architect, build,
  implementer, reviewer, reverse, tester (no cloud-arbiter). Uso bajo demanda
  ante APIs/versiones concretas; jamás consultas con secretos.
- Evidencia real: protocolo (resolve+query con fragmentos `useState`),
  sesión real vía gateway FAMR (`plugin:factory:context7 connected`;
  `resolve-library-id`+`query-docs` ejecutadas por el coordinador **y dentro
  del subagente reverse**), y adjunto al hijo delegado (ver frontera abajo).
- Auditor: ambas herramientas en allow explícito; cualquier otra del
  namespace ⇒ deny fail-closed.

### Playwright — CERTIFICADO en coordinador/subagentes (perfil aislado)
- Manifiesto: `npx -y @playwright/mcp@0.0.78 --headless --isolated
  --executable-path ${HOME:-/home/jcherre}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`
  (versión fijada; perfil en memoria: sin sesiones personales ni autenticadas).
- Herramientas proporcionales: tester, implementer, reviewer.
- Evidencia real: protocolo (navigate+snapshot sobre fixture local
  `127.0.0.1`, screenshot denegado fuera de raíces por el propio servidor) y
  sesión real (`plugin:factory:playwright connected`, `browser_snapshot`
  ejecutado). Las acciones ask (navegar/interactuar/capturar/evaluate)
  requieren aprobación humana interactiva: en sesiones `-p` sin UI quedan
  denegadas por el harness, que es el comportamiento correcto.
- Auditor: snapshot/console/network/find/wait = allow; navegación,
  interacción, captura, tabs y `browser_evaluate` = ask;
  `browser_run_code_unsafe` = **deny siempre** (ejecuta código arbitrario).

### REA — integrado por CLI oficial (MCP base rechazado con evidencia)
- Se intentó `mcpServers` por agente (reverse/architect): en sesión real el
  subagente reverse arrancó pero `mcp__rea__analyze_javascript_application`
  **no fue despachable** («no está declarada/despachable en su sesión»).
- Declararlo en la base costaría ~489k tokens de esquemas por sesión
  (medido): rechazado explícitamente, no por omisión.
- Integración vigente: skill `reverse-engineer-anything` preservada +
  CLI oficial `rea` 6.4.0 en reverse/architect, estático primero
  (verificado: `analyze_javascript_application` sobre fixture JS sintético
  con digest de evidencia, vía protocolo MCP del mismo binario; y
  `rea mcp doctor` healthy: 170/170 herramientas, digest de catálogo
  coincidente). Dinámico/captura/adb queda tras `ask` del Auditor (Bash) y
  autorización del operador, con aislamiento proporcional.
- Si el operador registra REA en su scope de usuario
  (`rea mcp add --agent claude-code`, acción humana separada), el catálogo
  del Auditor ya clasifica las 170 herramientas `mcp__rea__*` y
  `mcp__plugin_factory_rea__*`: 120 allow (análisis estático/declarativo) y
  50 ask (dinámico, captura, adb, mutación, escritura); el resto ⇒ deny.
  Esa clasificación se probó por hook (allow/ask/deny exactos).

## Auditor y seguridad (§5 del requerimiento)
Clasificación **explícita herramienta por herramienta** (nunca por namespace)
en `native/runtime/auditor-hook.mts`, con tests extendidos en
`test_auditor_hook` (allow context7/playwright-lectura/REA-estático; ask
navegación/captura/REA-dinámico; deny `browser_run_code_unsafe` y toda
herramienta externa no catalogada). Fail-closed preservado para el resto.
Sin secretos a terceros: las consultas Context7 son ids/temas de librería;
Playwright trabaja en perfil aislado local; REA no se declara en la base.

## Delegados (hijos SDK en sandbox) — frontera honesta
- Context7 se adjunta por agente al hijo (salvo grant `network=none`) vía
  SDK `mcpServers` con `mcpTools` validadas; el adjunto **no rompe** la
  delegación (modo real, identidad y uso reconciliados). Pero en 5 corridas
  reales el modelo hijo **no despachó** la herramienta (`toolsUsed` solo
  Glob/Read/Grep): primero el sandbox carecía de `/etc` (DNS `EAI_AGAIN`,
  corregido con bind RO de `/etc`), después el modo plan impedía ejecutar
  (corregido a `default` con conjunto cerrado de herramientas), y aun así el
  SDK no expuso la herramienta a la vista del modelo hijo. **No certificado
  dentro de delegados**; sí en coordinador/subagentes. `alwaysLoad:true` se
  probó y rompía el arranque del adaptador: revertido.
- Playwright/REA no se adjuntan al hijo: el sandbox no enlaza el caché de
  navegadores ni el runtime REA del host (decisión de aislamiento).

## Verificación
Suite nativa 56/56 con `-W error::ResourceWarning` (incl. regresiones del
Auditor y del adaptador MCP), `claude plugin validate --strict` ×2 PASS.
Commits de esta misión adicional: `bca1f3d` (manifiesto+Auditor) ·
`50894f7` (agentes) · `a958327` (hijo delegado) · `f2cf953` (REA CLI) ·
`c808972` (sandbox/adapter) · este documento.

## Pendientes que impiden declarar paridad total
1. REA como MCP efectivo en sesión (solo CLI certificado; MCP por-agente no
   despachó y el base es inviable por tokens).
2. Context7 despachado dentro de hijos delegados sandbox.
3. Playwright dentro de hijos delegados (aislamiento del sandbox).
La configuración original (`opencode.json`) no se modificó y los seis MCP
internos se conservan intactos.
