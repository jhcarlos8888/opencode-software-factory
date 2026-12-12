# Misión V — Estabilización RC

## §1 Seguridad y corrección de rutas (commit `4be8409`)

- **Precedencia crítica del planificador**: `fullTeam`, la instrucción de
  participación de los siete agentes (`requiresFullTeamInstructions`) o una
  auditoría integral de seguridad (`securityOperation.kind = "full_audit"`)
  anulan `mode=quick`. La salida expone `requestedMode` y `criticalPrecedence`;
  el roster calculado se conserva completo. Regresión cubierta: el caso
  «auditoría integral + equipo completo + quick» ya no se reduce al arquitecto.
- **Contención canónica (auditor)**: `browser_take_screenshot` valida el
  destino con `canonicalInside` (ancestro existente real resuelto), no con la
  forma léxica; un directorio simbólico que apunta fuera del proyecto se
  deniega. Las rutas REA de la herramienta completa se escanean recursivamente
  (profundidad ≤ 3, también dentro de `context`/`targets` anidados).
- **REA-lite endurecido**: symlinks dentro del artefacto que apuntan fuera de
  la raíz autorizada se rechazan (profundidad ≤ 6, ≤ 5000 entradas); el proceso
  REA corre en su propio grupo (`detached`, cwd = raíz) y al cancelar agota se
  mata el grupo SIGTERM → SIGKILL cerrando pipes; concurrencia acotada
  (`FACTORY_REA_MAX_CONCURRENT`, defecto 2, rango 1–4) con rechazo explícito
  «ocupado»; la evidencia redacta la raíz absoluta y el home; `exitCode != 0`,
  timeout o truncado devuelven `isError: true` además de `error` en la
  evidencia. Las peticiones stdio se procesan en paralelo acotado y se
  correlacionan por id.
- **Playwright offline**: el lanzador ya no usa `npx -y` (podía descargar).
  Resuelve `@playwright/mcp@0.0.78` solo desde instalaciones locales
  verificadas por versión exacta (caché `~/.npm/_npx`, instalación global o
  `FACTORY_PLAYWRIGHT_MCP_DIR`) y ejecuta su `cli.js` con `node`; si no existe,
  falla cerrado con la acción humana necesaria. El dry-run añade `mcpEntry`.
- **Sin advertencias de recursos**: la suite pasa también con
  `-W error::ResourceWarning` (procesos de test terminados con
  wait + cierre de pipes).

## §2 Coherencia de rutas de modelo — tres capas, sin confundirlas

`models.py routes` cruza cuatro capas por especialista. Desde la Misión V §2
cada ruta expone veredictos derivados honestos, calculados de la evidencia
real del registro:

| Campo | Significado |
|---|---|
| `assignmentVerdict` | `ejecutable` solo si existe fila de registro con proveedor habilitado y modelo `active`; `registrado-deshabilitado` si la fila existe pero está deshabilitada; `sin-registro` si no existe fila |
| `runtimeVerdict` | lo mismo para el primer modelo de `preferredModels` de la preferencia runtime (capa que consume el enrutador FAMR) |
| `assignmentLayerNote` | explica qué significa la asignación en cada motor |

Estado canónico resultante (verificado por CLI, sin cambiar ninguna
asignación — la importación fue de solo registro, 0 cambios):

- Las 7 asignaciones canónicas (`glm-5.3` ×3 en Claude;
  `opencode-go/deepseek-v4.1-flash` ×4 en OpenCode) quedaron registradas como
  filas **deshabilitadas** (`claude-suscripcion/glm-5.3`,
  `opencode-go/deepseek-v4.1-flash`, `opencode-go/deepseek-v4-pro`): son
  declaraciones, NO rutas ejecutables del gateway.
- En la ruta Claude nativa los agentes del plugin declaran `model: inherit`:
  ejecutan con el modelo de la sesión coordinadora. La asignación `glm-5.3`
  no fija el modelo ejecutado; presentarla como ruta efectiva sería falso.
- Las asignaciones `opencode-go/*` solo pueden ejecutarse mediante el
  ejecutor OpenCode con su autenticación propia (OpenCode Go es proveedor
  integrado de OpenCode; la configuración global del operador lo usa). Nunca
  pasan por el gateway FAMR.
- La capa runtime (preferencias `router_agent_prefs`) sí es ejecutable por
  FAMR cuando su modelo está habilitado: en el estado canónico,
  `openrouter/meta/muse-ember-1.1:free` para seis especialistas; la excepción
  honesta es `implementer`, cuya preferencia runtime apunta a
  `opencode-go/deepseek-v4.1-flash` (`registrado-deshabilitado` en FAMR).
- Los perfiles `economic`/`balanced`/`premium` están guardados, no aplicados
  como selección viva; `premium` sigue **no habilitado** (exige habilitación
  económica explícita del operador, fuera de esta misión).
- La cuarta capa, delegación del coordinador (selector de modelo de la
  interfaz), es independiente de las tres anteriores y no la gobiernan las
  asignaciones ni las preferencias.

Regla permanente: **asignación ≠ habilitación ≠ ejecución observada**. Ninguna
documentación debe presentar una asignación declarada como ruta ejecutable.

## §3 Segunda ruta de inferencia: LM Studio (bloqueada por hardware/operador)

Estado verificado en esta misión: el servidor local sigue **apagado**
(`curl` a `127.0.0.1:1234/v1/models` → conexión rechazada, rc=7). Por tanto:

- La segunda ruta queda **preparada y deshabilitada** en el registro FAMR
  (proveedor `lmstudio`, modelo
  `lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround`, GGUF presente).
- **No** se declara ninguna capacidad de inferencia local como verificada:
  sin servidor activo no hay identidad, streaming, herramientas ni telemetría
  observables, y no se inventa ninguna.
- Queda en el repositorio el sondeo real `scripts/lmstudio-probe.py`
  (solo lectura, una sola emisión por solicitud, sin reintentos ante resultado
  desconocido) que, cuando el operador arranque el servidor, verifica
  identidad del modelo servido, streaming, llamada a herramientas, modo JSON,
  presencia/ausencia honesta de `usage` y el prerrequisito de habilitación
  FAMR. La delegación FAMR, la contingencia y la cancelación solo podrán
  certificarse tras sondeo real + habilitación humana explícita.
- Acción humana pendiente (única): abrir LM Studio, cargar el modelo y pulsar
  «Start Server» en el puerto 1234; después ejecutar el sondeo.

## §4 Auditoría estructurada: causa probada, certificación sigue bloqueada

- **Captura diagnóstica** (`FACTORY_AUDIT_DEBUG_LOG` en `audit.mts`): en las
  auditorías reales el modelo cazador antepone sistemáticamente una frase de
  narración («Caza de cobertura en `vuln.py` — leyendo únicamente esa ruta…»)
  al objeto JSON. El JSON es válido, está completo y sin texto posterior; el
  parser estricto del orquestador lo descarta por la prosa previa, sin
  reparación (contrato deliberado del motor, no se debilita).
- **Formato endurecido**: los cuatro constructores de prompt (reconocimiento,
  cazador, crítico y verificación) exigen ahora que el primer carácter sea
  `{` y el último `}`, sin narración. Tras el endurecimiento, el modelo
  **sigue** anteponiendo una frase (verificado en un segundo intento real, con
  resultado conocido, no reintentado).
- **Presupuesto con caché**: el consumo del gateway en auditoría suma ahora
  `cacheReadTokens + cacheCreationTokens` (y la rama OpenCode equilibra con
  los mismos campos), en vez de solo entrada+salida.
- **Resultado honesto**: dos intentos reales Quick sobre fixture de un archivo
  (36.836 y 68.587 tokens conocidos, modelo free con precio 0 verificado)
  terminaron `incomplete/provider_unavailable` por descarte del cazador. La
  auditoría integral **no se certifica**: falta un proveedor/modelo elegible
  que cumpla el formato estricto (o LM Studio operativo como segunda ruta).
  No se declara PASS con evidencia incompleta y ASE sigue bloqueado.

## §5 Primer RC experimental (0.1.0-rc.1)

- Versión del plugin: `0.1.0-rc.1` en `native/plugin/.claude-plugin/plugin.json`
  (propagada al marketplace por `native/build.py`). La descripción declara el
  carácter experimental y que el núcleo **no** está certificado integralmente.
- Etiqueta honesta del RC: incluye §1–§4 de esta misión; la certificación
  integral sigue bloqueada (un solo proveedor elegible, auditoría real
  descartada por formato del modelo, LM Studio apagado). RC ≠ certificación.

### Procedimiento del propietario desde cualquier proyecto

Requisitos: repositorio clonado, `node` ≥ 24, `python3`, Claude Code con el
plugin instalado desde el marketplace local generado por el build.

1. Construye y publica el plugin una vez (en el repositorio):
   `python3 native/build.py` → `native/dist/factory/` + marketplace local.
2. Inicializa el estado nativo si aún no existe (idempotente, con respaldo):
   `bash scripts/factory-claude.sh init`
3. Diagnóstico real (estado, gateway, Playwright offline, LM Studio):
   `bash scripts/factory-claude.sh doctor`
4. Arranca el gateway FAMR local: `bash scripts/factory-claude.sh gateway start`
   (escucha solo en loopback; el token vive en el directorio de estado, jamás
   en el repositorio).
5. Desde **cualquier** proyecto, abre Claude Code con el plugin `factory`
   activo. El desarrollo usa las herramientas del plugin
   (`plan_task` respeta la precedencia crítica §1.1; el `auditor-hook` exige
   concesión de sandbox para mutaciones y deniega rutas fuera del proyecto).
   Las skills propias de cada proyecto se conservan: la fábrica complementa,
   nunca sobrescribe instrucciones del proyecto.
6. Modelos: consulta `python3 native/models.py routes --state-dir <estado>`
   antes de asumir qué ejecuta cada especialista (§2: asignación ≠
   habilitación). Cambios de modelo solo por el canal humano de la CLI con
   doble hash; ningún comando conversacional habilita rutas.
7. Actualización/rollback del plugin instalado:
   `bash scripts/factory-claude.sh update` / `bash scripts/factory-claude.sh rollback`.

## §6 Verificación final y publicación

- Suite nativa completa: **58/58 OK**, también con
  `-W error::ResourceWarning`.
- Secretos: `scripts/provision-provider-secrets.test.py` **8/8 OK**;
  escaneo de patrones de secretos sobre el diff `ecfc1e9..af6e934` sin
  hallazgos; `git diff --check` limpio.
- `npm run verify` (control-center): **PASS**.
- Tests del orquestador de auditoría (control-center): **78/78**.
- Commits pequeños por sección (`4be8409`, `40147d3`, `b546b98`, `43e5018`,
  `af6e934`) y push normal a `master` (`ecfc1e9..af6e934`).
- Artefactos locales ajenos (`.playwright-mcp/`, PNG sueltos) preservados sin
  tocar ni versionar.
- **Veredicto integral: NO certificada.** Bloqueos vigentes: un solo proveedor
  elegible (OpenRouter Ember free); la auditoría real se descarta por formato
  del modelo pese al endurecimiento; LM Studio apagado (acción del operador).
  ASE permanece bloqueado hasta cumplir los criterios.
