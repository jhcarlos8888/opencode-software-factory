# Software Factory — Claude Native Edition

Software Factory convierte Claude Code en una fábrica de ingeniería multiagente y multiproveedor: planificación adaptativa, siete especialistas, auditor determinista por hooks, enrutador de modelos FAMR con gateway local, presupuestos vinculantes y una interfaz web de control. Claude Code sigue siendo el único coordinador; no hay un segundo orquestador ni otra interfaz web paralela.

**Estado:** experimental **0.1.0-rc.8** (cierre de instalación y aceptación sobre RC7). **No certificado integralmente**: la certificación por componentes deja B (contingencia multiproveedor) y C (auditoría/remediación) bloqueados, y **ASE permanece bloqueado** hasta satisfacer sus criterios de entrada. RC8 corrige la experiencia operativa (enlace global del launcher, separación del Auditor por activación, perfil efectivo por proyecto y procedimiento LM Studio ejecutable); **el incremento de versión no es una certificación**.

| Identidad | Valor |
| --- | --- |
| Producto | Software Factory |
| Edición | Claude Native Edition |
| Plugin | `factory` (`factory@factory-local`) |
| Marketplace local | `factory-local` |
| Comandos | `/factory:*` (22 comandos + skill `status`) |
| Enrutador / gateway | FAMR (`router` + gateway Anthropic-Messages local) |
| Estado persistente | `~/.local/state/factory-gateway` (SQLite) |

## Contenido

- [Instalación en tres pasos](#instalación-en-tres-pasos)
- [Activar un proyecto](#activar-un-proyecto)
- [Asistente guiado de configuración](#asistente-guiado-de-configuración-factorysetup-alternativa-interactiva-al-activar)
- [Uso diario](#uso-diario)
- [Comandos](#comandos)
- [Especialistas](#especialistas)
- [Gateway FAMR, presupuestos y créditos](#gateway-famr-presupuestos-y-créditos)
- [Proveedores y modelos](#proveedores-y-modelos)
- [Manual rápido (10 pasos)](#manual-rápido-10-pasos)
- [Sesión normal (`claude`) frente a `factory-claude start`](#sesión-normal-claude-frente-a-factory-claude-start)
- [LM Studio local](#lm-studio-local-contingencia-sin-coste)
- [Auditoría y certificación](#auditoría-y-certificación)
- [Seguridad](#seguridad)
- [Diagnóstico](#diagnóstico)
- [Verificación y desarrollo](#verificación-y-desarrollo)
- [Limitaciones honestas](#limitaciones-honestas)
- [Qué requiere tu aprobación expresa](#qué-requiere-tu-aprobación-expresa-en-esta-cuenta)
- [Documentación técnica y modalidades anteriores](#documentación-técnica-y-modalidades-anteriores)

## Instalación en tres pasos

Requisitos: Claude Code oficial en `PATH`, Node.js, Python 3 y Git. La instalación es **por usuario**, usa solo mecanismos oficiales (`claude plugin marketplace add/install/update`), crea el enlace `factory-claude` en `~/.local/bin` y **no modifica la configuración global de Claude Code ni de OpenCode** más allá de registrar este plugin. Es reversible: desinstalar el plugin y retirar el enlace no borra tus datos.

```bash
cd opencode-software-factory

# 1) Revisa qué haría (no escribe nada)
scripts/install-factory.sh --dry-run

# 2) Instala: respaldos previos vía `factory-claude update`, marketplace
#    oficial, plugin factory@factory-local y enlace en PATH
scripts/install-factory.sh

# 3) Comprueba la instalación en un proyecto cualquiera
cd /ruta/a/tu/proyecto && claude
```

Dentro de Claude Code, `/factory:doctor` verifica la instalación. Para revocar conservando tus datos: `claude plugin uninstall factory@factory-local --keep-data` y elimina el enlace `~/.local/bin/factory-claude` si ya no lo usas (el estado en `~/.local/state/factory-gateway` no se borra). Opciones del instalador: `--skip-plugin` (solo artefacto + enlace) y `--force-link` (reemplaza un enlace existente distinto).

> En la cuenta donde se desarrolló RC7, la instalación persistente en la cuenta real **no se ejecutó**: se verificó en un `HOME` aislado y quedó preparada para tu aprobación (ver [más abajo](#qué-requiere-tu-aprobación-expresa-en-esta-cuenta)).

## Activar un proyecto

La fábrica se activa **por proyecto**, en la BD persistente compartida (`factory_project_activations` en la misma SQLite del estado canónico; solo datos declarativos no sensibles):

```bash
cd /ruta/a/tu/proyecto && claude
/factory:activate            # recorrido guiado (Etapas A–G)
/factory:activate premium    # o directamente con un perfil
/factory:deactivate          # revierte conservando perfil y preferencias
```

- `/factory:activate` descubre el proyecto (manifiesto, build, tests), propone un perfil (`economic` por defecto recomendado, `balanced`, `premium`, `custom`; `quality` se acepta como alias de `premium`) y deja la activación registrada con la **raíz canónica** del repo: da igual lanzarlo desde un subdirectorio; los worktrees enlazados de Git comparten la activación de la raíz principal; los proyectos sin Git se activan por su propia ruta.
- La activación es **idempotente** y reversible: desactivar conserva perfil y preferencias para reactivar después.
- **Recuperación automática de sesión**: el hook `SessionStart` inyecta un contexto breve solo si el proyecto está activo («FÁBRICA ACTIVA · perfil … · raíz …»). Si el proyecto no está activo, o el hook falla, no dice nada y **nunca bloquea** el arranque (fail-open, a propósito: que la fábrica no impida abrir Claude).
- Activar **no** cambia asignaciones de especialistas ni habilita proveedores: eso sigue siendo exclusivamente por el canal humano de terminal (`models.py`, ver [Proveedores y modelos](#proveedores-y-modelos)). El asistente conversacional *prepara* y explica; nunca aplica cambios de modelos/proveedores ni pide claves por el chat.

Estados guardados por el plugin: si `CLAUDE_PLUGIN_DATA` apunta a su ubicación por defecto y ya existe el estado canónico `~/.local/state/factory-gateway`, se usa el canónico (una sola fuente de verdad); si no existe todavía, el plugin crea y usa su propia ubicación. Los directorios de estado indicados explícitamente (tests, entornos aislados) jamás se remapean.

## Asistente guiado de configuración (`/factory:setup`, alternativa interactiva al activar)

`/factory:setup` prepara la configuración con criterio y te deja los comandos humanos exactos:

1. **Descubrimiento** proporcional del proyecto (lenguaje, framework, build, pruebas).
2. **Perfil** recomendado (editable) como plantilla de asignaciones.
3. **Proveedores**: estado real de cada uno distinguido en *configurado / conectado / catálogo / elegible / bloqueado / cuota / cooldown / privacidad*, sin inventar telemetría que el servidor no proporcione.
4. **Especialistas y contingencia**: motor/modelo por especialista, alternativas ordenadas autorizadas y presupuesto si existe. Orden de contingencia por defecto: Go (cuota incluida) → Free → OpenRouter-cero verificado → Groq/NVIDIA elegibles → LM Studio local.
5. **Aplicación**: solo cuando **tú** ejecutas en tu terminal la CLI humana transaccional (`models.py export → editar → import` (preview) `→ import --apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>`). Sin tu gesto manual, ningún cambio de proveedor/modelo/asignación queda aplicado.

## Uso diario

Patrón habitual dentro de Claude Code, en un proyecto activado:

1. Describe la tarea: la planificación adaptativa (Quick / Adaptive / Deep) propone equipo y alcance; la precedencia crítica (equipo completo o auditoría integral) siempre anula Quick.
2. Los especialistas trabajan como subagentes consultivos; el coordinador (tú, en la sesión principal) decide.
3. `/factory:status` (skill) resume estado: activación del proyecto, runs, consumo y cuellos conocidos.
4. Para auditar: **no existe un comando `/factory:audit`** en el inventario; la auditoría se ejecuta con las herramientas MCP `audit_*` del servidor `factory_audit` (p. ej. `audit_preflight`, `audit_run_real`) invocadas desde la sesión con el flujo guiado por el coordinador, y la certificación por componentes con `/factory:certify` solo cuando la evidencia lo sostenga (ver [Auditoría y certificación](#auditoría-y-certificación)).
5. Si una delegación queda en estado ambiguo (p. ej. un 429 tras posible consumo), **nunca se repite**: se reanuda creando instancias nuevas autorizadas, jamás reinterpretando la petición desconocida.

## Comandos

22 comandos `/factory:*` más la skill invocable `status`:

| Comando | Para qué |
| --- | --- |
| `activate` / `deactivate` | Activar/desactivar la fábrica en este proyecto (persistente, con recuperación `SessionStart`) |
| `setup` | Asistente guiado de configuración (prepara; no aplica cambios de modelos) |
| `gateway` | Estado y arranque del gateway FAMR local |
| `doctor` | Diagnóstico integral de instalación, estado y rutas |
| `models` / `providers` | Ver modelos/proveedores registrados y su elegibilidad |
| `assign` | Asignaciones por especialista (preparación; aplicación solo por `models.py`) |
| `profile` | Perfiles de asignación almacenados |
| `favorites` | Modelos favoritos por proveedor (solo IDs de catálogo) |
| `quota` | Cuotas conocidas declaradas (sin telemetría inventada) |
| `router` | Decisiones del enrutador FAMR y motivos de exclusión |
| `resume` | Reanudar trabajos: instancias nuevas autorizadas, nunca repeticiones ambiguas |
| `build` / `test` / `review` | Construcción, pruebas y revisión asistidas por especialistas |
| `benchmark` | Comparar directo vs adaptativo con coste honesto |
| `security` | Postura de seguridad: sandbox, secretos, permisos |
| `config` | Configuración visible de la fábrica |
| `usage` | Consumo registrado por motor/proveedor, reconciliado |
| `certify` | Certificación por componentes con evidencia (nunca por ausencia de filas) |
| `reverse` | Ingeniería inversa asistida (REA-lite, fail-closed) |

**Skills invocables por el usuario** (no son comandos; el modelo no puede invocarlas por sí mismo): `/factory:plan` (planificador adaptativo), `/factory:status` (estado efectivo: activación, perfil —aplicado o solo declarativo—, runs y consumo) y `/factory:workflow` (flujo completo de análisis sin doble orquestación).

## Especialistas

Siete subagentes consultivos originales, cuyas asignaciones se conservan tal cual las definiste: la instalación y la activación **no las modifican**. Cada especialista declara motor/modelo asignado, alternativas autorizadas y presupuesto; cualquier cambio exige tu canal humano (`models.py`). En el estado de desarrollo, arquitecto/revisor/árbitro-cloud usan Claude y el resto motores auxiliares; tu estado puede diferir y prevalece el tuyo.

## Gateway FAMR, presupuestos y créditos

El gateway local traduce Anthropic Messages ↔ el protocolo de cada proveedor y aplica antes de inferir:

- **Identidad auténtica pre-entrega**: el modelo servido por el upstream se valida contra el declarado; si no coincide, no se entrega nada.
- **Presupuesto vinculante por credencial**: reserva atómica previa; al liquidar, el consumo desconocido ⇒ error, **jamás 0/0**. Un acierto tras un intento ambiguo (p. ej. 429) liquida como consumo desconocido con `priorAmbiguousConsumption`, nunca como cero gratis.
- **Clasificación de ceros**: solo se liberan créditos con cadena probada de no-inferencia; un 429 nunca se asume cero.
- **Contingencia sin reintentos post-envío**: 401/403/404/429 ⇒ una contingencia; 5xx/timeout/stream parcial ⇒ sin reintento automático.
- **Sandbox obligatorio** (bwrap) en la ruta Claude real, y auditor por hooks PreToolUse/PostToolUse en cada herramienta.

## Proveedores y modelos

Tres capas que no debes confundir: **asignación** (qué especialista usa qué modelo), **habilitación** (qué proveedores/modelos están activos y elegibles) e **identidad observada** (qué modelo respondió de verdad). Solo la tercera acredita una ejecución.

- La administración es solo por tu terminal: `native/models.py` (export/import transaccional con doble hash y respaldo, `provider-connect`/`provider-revoke`, tokens del gateway). Ningún MCP ni ningún modelo puede invocarla ni sustituirla como autorización.
- Secretos fuera del repo (`~/.config/software-factory/secrets/providers.env`, permisos 600), aprovisionados con `scripts/provision-provider-secrets.py`. **Nunca** pegues claves en el chat ni en archivos del proyecto.
- Precio cero «verificado» exige reverificación; cuota incluida y coste desconocido son categorías distintas y se muestran como tales.
- Sin autorización no hay consumo de pago adicional: nada de «Use Balance», descargas de modelos ni activación de proveedores de pago por parte de la fábrica.

## Matriz económica definitiva (perfil predeterminado: `economic`)

El perfil **economic** es el predeterminado del launcher (`factory-claude start`/`activate` sin perfil), de `/factory:activate` sin argumento y de proyectos nuevos; un proyecto con otro perfil explícito lo conserva. Las **asignaciones globales originales no se tocan**: la matriz se aplica como superposición del perfil.

| Especialista | Motor | Modelo preferido (perfil economic) |
|---|---|---|
| Architect | Claude | `opencode-go-claude/deepseek-v4.1-flash` |
| Build | OpenCode | `opencode-go/mimo-v2.6-flash` |
| Cloud-Arbiter | Claude | `opencode-go-claude/deepseek-v4.1-flash` |
| Implementer | OpenCode | `opencode-go/glm-5.3-flash` |
| Reverse | OpenCode | `opencode-go/deepseek-v4.1-flash` |
| Reviewer | Claude | `opencode-go-claude/glm-5.3-flash` |
| Tester | OpenCode | `opencode-go/mimo-v2.6-flash` |

Coordinador principal preferido: DeepSeek V4.1 Flash vía OpenCode Go. `factory-claude start` (y `factory-claude coordinator auto`) selecciona ANTES de la sesión una ruta según catálogo y evidencia de cuota: Go si el catálogo responde y no consta agotamiento vigente (el catálogo **no demuestra** cuota restante; sondeo de inferencia solo por autorización explícita) → OpenRouter Ember Free → LM Studio local — vía `--settings` por proceso (tu configuración global no se toca; si Claude Code no permite migrar una sesión activa, la recuperación es sesión nueva + contexto SessionStart: nunca se repiten peticiones ambiguas).

Contingencias **persistidas** en el registro (preferencias `preferredModels` con `agent-preferred-first` + favoritos por motor; el motor jamás cambia en silencio: `allowEngineChange=false`):

- **Claude Code:** Go vía Anthropic (DeepSeek/GLM/MiMo Flash, Ember Free) → OpenRouter Ember Free → Groq elegible → NVIDIA elegible → LM Studio.
- **OpenCode:** Go del ejecutor → OpenCode Free oficial (`*-free`) → OpenRouter → Groq → NVIDIA → LM Studio. **OpenRouter es por motor:** Claude Code solo selecciona Ember Free; OpenCode tiene además DeepSeek/GLM/MiMo Flash de OpenRouter como favoritos, pero con precio real >0 verificado (DeepSeek $0.14/$0.42, GLM $0.074/$0.24, MiMo $0.14/$0.28 por 1M), por lo que quedan **deshabilitados y bloqueados** para inferencia automática (tier `balanced`, pendientes) hasta tu verificación/autorización por `models.py`. No hay variantes `:free` de esos tres en el catálogo a 2026-12-13.

Favoritos por motor y proveedor (27 en la propuesta definitiva; favorito ≠ registrado ≠ autorizado ≠ elegible ≠ disponible ≠ observado — un favorito puede estar pendiente, p. ej. Groq/NVIDIA deshabilitados y sin verificar). Coste marginal cero en todo lo económico: **Use Balance jamás**, modelos de pago deshabilitados, herramientas de Go y los Flash pendientes de verificación explícita; las delegaciones reales excluyen modelos sin `toolsVerified=true`. Ember Free vía OpenRouter (Claude) y OpenCode Free (OpenCode) son las contingencias demostradas (docs 32–34).

La configuración económica definitiva fue aplicada en la cuenta de aceptación (27 favoritos, 22 modelos, 8 proveedores registrados y 5 habilitados; asignaciones originales intactas). En otras instalaciones, comprueba primero el estado local. Si aún necesitas aplicar la propuesta, usa el canal humano `models.py import` y un preview reciente con ambos hashes; no reutilices hashes históricos ni apliques de nuevo una propuesta ya aplicada. Consulta el doc 32 §5. La propuesta anterior queda superada.

## LM Studio local (contingencia sin coste)

LM Studio puede actuar como proveedor local gratuito tras el gateway, sin clave y **solo en loopback** (`127.0.0.1`); un upstream no-loopback descarta el proveedor (fail-closed). El gateway envía el ID desnudo del modelo y usa el `usage` que el servidor LM Studio realmente devuelve si lo devuelve (no se inventa telemetría).

Verificado inicialmente en RC7 sobre una **copia aislada** del estado: identidad servida, streaming con usage liquidado, y llamadas a herramientas (`tool_use`) a través del gateway. El sondeo directo además confirmó que el modo JSON estricto tipo OpenAI devuelve HTTP 400 en ese servidor; el gateway no envía `response_format`, así que no bloquea la delegación.

En la cuenta de aceptación RC8 ya está habilitado en el registro; su disponibilidad depende de que el servidor esté encendido. Para habilitarlo en otra instalación, utiliza el siguiente procedimiento humano. Este procedimiento se ensayó de punta a punta sobre una **copia** del estado canónico en RC8 (preview + apply con ambos hashes + respaldo/revert) sin tocar el canónico:

1. Arranca LM Studio, carga `qwen3-coder-30b-a3b-instruct-q4km-autoround` y pulsa *Start Server* (puerto 1234). Verifica la evidencia de herramientas **antes** de marcar nada (un solo turno local, sin coste):

   ```bash
   curl -s http://127.0.0.1:1234/v1/chat/completions -H 'content-type: application/json' -d '{"model":"qwen3-coder-30b-a3b-instruct-q4km-autoround","max_tokens":64,"messages":[{"role":"user","content":"Call ping with no arguments."}],"tools":[{"type":"function","function":{"name":"ping","description":"ping","parameters":{"type":"object","properties":{}}}}],"tool_choice":"required"}'
   # Debe devolver choices[0].message.tool_calls con name "ping". Sin eso, NO marques toolsVerified.
   ```

2. Exporta y edita el JSON: proveedor `lmstudio` → `"enabled": true`; modelo → `"status": "active"` (**no** `"enabled"`: el registro solo admite `active|cooldown|disabled`), `"capabilities": {"tools": true, "streaming": true}`, y en `eligibility` añade `"toolsVerified": true` únicamente tras el paso 1. Para contingencia **mixta** (conservar OpenRouter y usar LM Studio como alternativa) **no** uses `local-only` (excluye todo lo cloud): en `agentPrefs` de los especialistas elegidos pon `"providerPolicy": "subscription+free"` (incluye `local`). Para evaluación por proyecto sin tocar asignaciones globales, añade en `profiles.custom.assignments` el ID exacto `lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround` para esos especialistas y activa ese proyecto con el perfil `custom`: la plantilla se aplica como configuración efectiva solo en ese proyecto.

   ```bash
   python3 native/models.py export --state-dir ~/.local/state/factory-gateway --out /tmp/factory-models.json
   # edita los campos anteriores en /tmp/factory-models.json
   python3 native/models.py import --state-dir ~/.local/state/factory-gateway --file /tmp/factory-models.json
   # el preview imprime configHash=… y proposalHash=…; aplicar exige AMBOS:
   python3 native/models.py import --state-dir ~/.local/state/factory-gateway --file /tmp/factory-models.json --apply --expect-hash <configHash> --expect-proposal-hash <proposalHash>
   ```

3. Arranca el gateway en modo mixto. El token del gateway es **obligatorio** (fail-closed); el launcher `factory-claude` lo genera/lee de `$STATE/gateway-token` (600) automáticamente, así que el camino corto es:

   ```bash
   FACTORY_GATEWAY_PROVIDERS=openrouter,lmstudio \
   FACTORY_GATEWAY_MODELS="openrouter/meta/muse-ember-1.1:free,lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround" \
     factory-claude gateway start
   # Equivalente manual (token desde el fichero del launcher):
   # FACTORY_GATEWAY_TOKEN="$(cat ~/.local/state/factory-gateway/gateway-token)" \
   # FACTORY_GATEWAY_PROVIDERS=openrouter,lmstudio FACTORY_GATEWAY_MODELS="…" scripts/run-factory-gateway.sh
   ```

   Revertir la importación si algo falla: `python3 native/models.py revert --state-dir ~/.local/state/factory-gateway --backup <backup-del-preview>`.

Si el servidor está apagado o el modelo no está cargado, el gateway simplemente no lo ofrece: sin telemetría inventada.

> **Instancias obsoletas (RC8):** `gateway start` guarda la huella de la configuración efectiva en `$STATE/gateway-config.json`. Si ya hay un gateway en marcha con **otra** configuración (o sin huella), el arranque se niega con instrucciones de parar y rearrancar — nunca reutiliza en silencio. `gateway stop` elimina la huella.
>
> **Propuesta económica (2026-12-13):** la definitiva sustituye a la de RC8 (ver «Matriz económica definitiva» arriba y el doc 29); la de RC8 no debe aplicarse — `validate` OK y `preview` con «Asignaciones: cambios 0» (solo cambios aditivos: LM Studio habilitado/activo/`toolsVerified`, plantilla `economic` 7/7, favoritos por tier). Aplicación humana con doble hash (vigente: `configHash=2c0b5145…`, `proposalHash=426066e7…`; detalle y comando exacto en el doc 31). Favoritos ≠ elegibles ≠ disponibles: un favorito solo se usa si además es elegible y está disponible en el registro.

## Manual rápido (10 pasos)

Terminal = tu shell. Dentro de Claude = sesión `claude` ya abierta en el proyecto.

1. **Instalar una sola vez** (terminal): `scripts/install-factory.sh` (revisa antes con `--dry-run`).
2. **Activar un proyecto** (dentro de Claude): `/factory:activate` — o en terminal: `factory-claude activate` / `cd proyecto && factory-claude start` (auto-activa en el primer uso si nunca tuvo fila).
3. **Recuperar la activación**: nada que hacer — el hook `SessionStart` la anuncia en cada sesión nueva del proyecto activado; consúltala con `/factory:status`.
4. **Configurar favoritos** (terminal, canal humano): `python3 native/models.py export --state-dir ~/.local/state/factory-gateway --out /tmp/f.json`, edita `favorites`, y aplica con `import --apply --expect-hash … --expect-proposal-hash …` (ambos hashes del preview).
5. **Configurar contingencias**: en ese mismo JSON, `agentPrefs[<agente>].providerPolicy` (p. ej. `subscription+free` para mixto cloud+local; `free-only` solo gratuitos cloud; `local-only` solo local) y las alternativas autorizadas por especialista, sin tocar asignaciones si no quieres.
6. **Cambiar perfiles**: por proyecto con `/factory:activate <economic|balanced|premium|custom>` (alias `quality` = `premium`) — la plantilla del perfil se aplica como efectiva en ese proyecto cuando tiene overrides; las asignaciones globales no se modifican. Cambiar la plantilla: paso 4 (`profiles.<nombre>.assignments`).
7. **Arrancar el gateway** (terminal): `factory-claude gateway start` (o `factory-claude start` para sesión completa con gateway+entorno).
8. **Utilizar LM Studio**: procedimiento completo en [LM Studio local](#lm-studio-local-contingencia-sin-coste) (verificar tools → importar con ambos hashes → gateway mixto).
9. **Desactivar la fábrica** (dentro de Claude): `/factory:deactivate` — revierte la activación y conserva perfil/datos; en terminal: `factory-claude deactivate`.
10. **Actualizar y revertir** (terminal): `factory-claude update` (respaldo + rebuild + validate) y, si el plugin está instalado oficialmente, `claude plugin marketplace update factory-local && claude plugin update factory@factory-local` + reiniciar la sesión. Revertir artefacto: `factory-claude rollback`. Revertir configuración de modelos: `models.py revert --backup <…>`.

## Sesión normal (`claude`) frente a `factory-claude start`

| | `claude` (normal) | `factory-claude start [proyecto]` |
| --- | --- | --- |
| Plugin, hooks y 9 servidores MCP | Sí (si el plugin está instalado oficialmente) | Sí (una sola copia: la instalada si existe; si no, `--plugin-dir` al artefacto) |
| Recuperación de activación (`SessionStart`) | Sí, en proyectos activados | Sí; además auto-activa en el primer uso (respeta una desactivación previa) |
| Auditor pleno por proyecto | Solo en proyectos activados (RC8 §2) | Igual; en `start` el proyecto queda activado en el primer uso |
| Variables de gateway/sandbox/delegación | Solo las que tu shell ya exportara antes de abrir `claude` | Las fija el launcher para ese proceso: `FACTORY_NATIVE_CLAUDE_REAL=1`, URL del gateway levantado, `FACTORY_SANDBOX_BWRAP=1`, estado canónico |
| Coordinador en LM Studio (sin tocar tu config global) | — | `factory-claude coordinator lmstudio [proyecto] [-- args…]`: `--settings` **por proceso** hacia `http://127.0.0.1:1234` (modelo local en todos los slots); el coordinador es solo el modelo de sesión principal — no cambia asignaciones ni gateway. Verificado para chat/lectura MCP; la autonomía multitarea del modelo local quedó limitada en la aceptación (doc 28, CR-1e) |

Consecuencia honesta: con `claude` a secas tienes plugin, MCP, hooks y activación, pero **las delegaciones reales completas** (gateway + sandbox + credenciales por ejecución) están pensadas para `factory-claude start`; las variables fijadas *después* de abrir Claude no reconfiguran sus servidores MCP ya arrancados. Los 9 servidores MCP del plugin son: `filesystem`, `planner`, `ledger`, `delegate`, `audit`, `router`, `context7`, `playwright` y `rea_lite` (compruébalo con `/factory:doctor`). Que el modelo local responda en LM Studio **no** certifica la fábrica: solo prueba ese servidor.

## Auditoría y certificación

- El contrato es el **resultado terminal** auténtico (finish_reason/result del SDK o respuesta completa del proveedor): narraciones intermedias no cuentan como resultado.
- La certificación exige evidencia positiva completa (cobertura, identidad observada y consumo íntegramente conocido y reconciliado). **Jamás** se declara PASS por datos declarativos, ausencia de filas ni filas retrospectivas fabricadas.
- Estado actual: núcleo y componentes con verificación de contrato extensa, pero **sin certificación integral**; quedan bloqueados B (contingencia multiproveedor real) y C (auditoría/remediación con cobertura completa). Hasta cerrarlos, **ASE está bloqueado** y el desarrollo se detiene en la aceptación operativa del propietario.
- Aceptación funcional (doc 33): siete especialistas ejecutados acumuladamente en tres rondas y nueve MCP con operaciones comprobadas (Audit solo preflight). Aceptación Deep única (doc 34): cinco de siete especialistas completados, telemetría OpenCode y cinco handoffs verificados; el revisor falló tras consumo liquidado y el árbitro no se ejecutó. No se otorgó certificación. Las suites reportadas son 85/85 piloto y 671 + 22 orquestación.
- Uso diario y Deep final (docs 35–37): permisos por intersección con edición real bajo bwrap (Adaptive completado), harness reproducible en subproceso fresco (`scripts/run-project-tests.py`), `toolCalls` v1+v2, y causa raíz del reviewer inestable demostrada y corregida — el CLI emitía una petición auxiliar de título de sesión que abortaba (`settled_unknown`); desactivada en delegaciones headless con regresión sintética. Deep final sobre proyecto sintético: **7/7 especialistas con telemetría conocida**, harness 6/6, veredictos libres de reviewer (correcto) y árbitro (apto), cierre `succeeded/achieved/passed` con `certification:"not-granted"` (sin certificación integral). Suites: 92/92 piloto, 678 + 22 orquestación.
- Transición al uso profesional (doc 38): plugin instalado sincronizado 111/111 con el artefacto (`plugin update` en la misma versión era no-op; `install-factory.sh` corregido); perfil **economic por proyecto** verificado con overlay sin tocar asignaciones globales; proyecto Spring Boot/Gradle hexagonal con defecto de borde corregido por la fábrica (7/7, Gradle 5/5, skills de arquitectura/calidad/depuración ejercitadas); laboratorio de seguridad aislado remediado y revalidado (Bandit 6→0, pip-audit 26→0 vulns, validación en bwrap; certificación evaluada y **no otorgada**); escenarios `status`, `continuous-workflow` y reverse-engineering sobre artefacto compilado, con métricas por especialista y oportunidades de optimización identificadas sin implementar. Evidencias de las rondas preservadas en privado fuera del repo.
- La auditoría Claude real llegó a producir hallazgos parciales en intentos acotados, pero quedó `incomplete` (presupuesto de validación, cooldown de proveedor free, consumo desconocido puntual): sin cobertura completa ni consumo conocido no hay remediación ni certificación.

## Seguridad

- Hooks del Auditor por activación (RC8 §2): en proyectos **activados**, PreToolUse es **fail-closed** (si no puede evaluar, bloquea) y PostToolUse emite recibos. En proyectos **no activados** esas decisiones no gobiernan: las herramientas ajenas siguen el flujo de permisos nativo de Claude Code, mientras que las operaciones propias de la fábrica (`mcp__plugin_factory_*` y `mcp__rea__`) conservan su clasificación completa y activar/desactivar exige aprobación humana (ask; jamás Bash irrestricto). Esto endurece las sesiones activadas; no equivale por sí solo a una sandbox.
- Sandbox bwrap **obligatorio** en la ruta Claude real del gateway.
- Secretos solo en `~/.config/software-factory/secrets/` (600), jamás en código, Git, documentación, logs, SQLite, prompts ni informes. Cualquier escaneo del diff de RC7 no encontró secretos (solo se *retiraron* rutas absolutas de un computador, p. ej. `JAVA_HOME`/`GHIDRA_INSTALL_DIR`, del `.mcp.json`: REA-lite ya no depende de rutas de una máquina concreta).
- El plugin no expone herramientas MCP que escriban configuración global del usuario; `models.py` es un canal humano de terminal, fuera del alcance de los modelos.
- El Control Center web se conserva como modalidad separada (ver [más abajo](#documentación-técnica-y-modalidades-anteriores)); la edición nativa no lo sustituye ni lo duplica.

## Diagnóstico

Empieza siempre por `/factory:doctor` y `/factory:status` dentro de Claude Code. Síntomas frecuentes:

| Síntoma | Causa probable / acción |
| --- | --- |
| «La fábrica no se activó al abrir la sesión» | El proyecto no está activado: `/factory:activate`. El hook `SessionStart` es silencioso si está inactivo (a propósito). |
| `policy-excluded-kind` | La política del especialista excluye ese tipo de proveedor (p. ej. `free-only` con un proveedor `local`): ajusta `providerPolicy` en `agentPrefs` vía `models.py` si quieres permitirlo. |
| `tools-not-verified` | El modelo no tiene `eligibility.toolsVerified: true`. Verifícalo de verdad antes de marcarlo. |
| Proveedor LM Studio ausente del arranque | Upstream no-loopback (descartado fail-closed) o servidor apagado/modelo no cargado. |
| Consumo «desconocido» tras un 429 | Correcto por diseño: jamás se asume cero. El importe queda como desconocido con `priorAmbiguousConsumption`. |
| Gateway no arranca | Revisa `FACTORY_GATEWAY_TOKEN` (fail-closed sin token), el estado canónico y los proveedores efectivos en la línea de arranque. |

## Verificación y desarrollo

Comandos reales de esta versión (resultados registrados en el [doc 24](docs/claude-native-factory/24-mision-x.md), el [doc 25](docs/claude-native-factory/25-cierre-tecnico-rc6.md) y el [doc 26](docs/claude-native-factory/26-mision-final-operativa.md)):

```bash
python3 -W error::ResourceWarning -m unittest native.test_pilot              # 113/114 + fixture corregido y revalidado 1/1 (doc 44)
python3 scripts/extract-metrics.test.py                                      # 29/29 OK
python3 scripts/provision-provider-secrets.test.py                           # 8/8 OK
bash scripts/verify-factory.sh                                               # estricto, PASS (×2)
(cd control-center && npm run verify)                                        # orquestación 749 ✔ + 22 scripts ✔, 0 fallos, + tipos + auditoría
claude plugin validate native/dist/factory --strict                         # PASS
control-center/node_modules/.bin/tsx native/scripts/native-optimization-benchmark.mts --json  # exit 0, 5 casos, invariantes 0 (caracteres de prompt, no tokens)
python3 scripts/extract-metrics.py                                           # extractor métricas RC8 con duraciones reales
```

Optimización nativa opt-in (`FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1`; solo el
literal `"1"` activa; por defecto desactivada y byte-idéntica en los campos y
eventos de optimización; la instrumentación `toolTelemetry` de `get_usage` es
P0 preexistente y no depende del flag): contexto
selectivo de skills sobre el catálogo multi-raíz (16 skills) con dedupe
exacto y límite de bloque, presupuestos adaptativos consultivos, concurrencia
por olas y disponibilidad de proveedor con colector readOnly de FAMR (el veto
procede SOLO de `cooldown`/`exhausted` explícitos del candidato requerido;
si FAMR admite una alternativa no vetada se conserva su ruta habitual, sin
segundo router. `unknown` no veta; ciclos solo advisory). No se midió inferencia real: los benchmarks
son de caracteres sobre fixtures sintéticos y en modo `selected` el prompt
crece (no es un ahorro).

**Integridad de handoffs (siempre activa, independiente del flag):** el
ledger conserva informes observados íntegros y redactados, verifica sus
hashes/longitudes y bloquea la sustitución por declaraciones del
coordinador. `get_handoff` recupera páginas verificadas del mismo proyecto;
`run_delegation.handoffRefs` transfiere hasta seis informes observados de
la misma ronda a otro especialista, comprobados antes de reservar. El
contexto compuesto tiene un límite explícito de 90.000 caracteres UTF-16
(antes del sufijo del runtime); superar el límite produce un error, nunca
un recorte silencioso. El registro puede almacenar hasta 2.000.000
caracteres; los ejecutores pueden tener límites de transporte inferiores.
Los originales históricos ya truncados no se reconstruyen por inferencia.
Mantener la optimización experimental desactivada en uso diario hasta medir
su beneficio real. Ver doc 44 para las pruebas de ambos motores.

Mejoras de instrumentación y telemetría (commits P0-P2):

- `countOpenCodeToolCalls` conserva su contrato `Record<string, number>` de NOMBRE de herramienta → conteo: sin fingerprints ni claves numeradas. Los agregadores internos usan `Map` y la conversión final define cada clave como propiedad propia (`Object.fromEntries` usa CreateDataProperty, no el setter de `Object.prototype`): una herramienta llamada `__proto__`, `constructor` o `toString` cuenta como dato, sin contaminar la herencia ni producir `NaN`.
- `trackCodeToolUsage` es la telemetría complementaria SEPARADA (`OpenCodeToolTelemetry`): `telemetryStatus` (`empty`/`complete`/`partial`), `totalCalls`, `duplicates`, `identities` (agentes → herramientas), `calls`, `unique_count`, `repeat_count`, `fingerprints`, `progress` (huellas nuevas a lo largo del orden de mensajes), `missing_telemetry` y `unknown` (`withoutIdentity`/`withoutArgument`/`withoutResult`/`withoutFingerprint`). La huella es el prefijo hex de 16 caracteres del SHA-256 del JSON canónico del argumento COMPLETO (claves ordenadas, profundidad acotada): el argumento crudo NUNCA se guarda, y no hay huella si el argumento no es serializable de forma estable (`undefined`, función, símbolo), hay un ciclo o supera la profundidad 32 — se declara desconocido, jamás se fabrica una huella parcial.
- `native/runtime/delegate.mts` adjunta esa telemetría de forma ADITIVA (campo `toolTelemetry`) junto a `toolCalls`; `native/runtime/ledger.mts` la agrega por evento en `get_usage` con estado consolidado: sin eventos con telemetría ⇒ `unknown`; cualquier evento sin `toolTelemetry`, o con `telemetryStatus` `partial`/`empty`/inválido/ausente ⇒ `partial`; `complete` SOLO si todos los eventos usage-tokens traen `toolTelemetry` con `telemetryStatus` `complete`. El índice plano de llamadas (`calls`) se acumula con prototipo nulo para tolerar claves especiales sin contaminación y conserva solo valores numéricos positivos.
- El extractor `scripts/extract-metrics.py` lee estructuras auténticas (`run.rows`/`agents.rows`/`events.rows`/`reservations.rows`) y produce reportes JSON normalizados: duraciones reales desde `started_at`/`finished_at` (`durationSeconds: null` si alguna marca no es parseable o las dos no son comparables — una naive y otra aware), toolCalls por agente y tipo con la telemetría auténtica en la sección explícita `toolCalls.telemetry`, tokens Claude+OpenCode, y reconciliación de reservas SIN doble conteo (`settled` describe el mismo consumo que los eventos usage-tokens: se agrega por separado, jamás se suma). NO se fabrican huellas de grep u otra herramienta: si la evidencia no contiene telemetría auténtica de argumentos, reporta `grepFingerprints: "unavailable"`.

El artefacto nativo se reconstruye sin reutilizar restos de versiones anteriores y con respaldo del artefacto previo. `native/build.py` se NIEGA a sobrescribir un artefacto existente (aborta con «Existing artifact preserved; remove reviewed generated native/dist/factory manually or build in fresh worktree»), así que el procedimiento oficial es uno de estos dos:

```bash
# a) Reconstrucción con respaldo automático del artefacto previo:
#    factory-claude.sh mueve el artefacto actual a
#    $FACTORY_BACKUPS_DIR/pre-update-<fecha>/factory-dist, ejecuta
#    native/build.py y valida el resultado con claude plugin validate --strict.
FACTORY_BACKUPS_DIR="$HOME/.local/state/factory-integration-backups" bash scripts/factory-claude.sh update

# b) Alternativa equivalente: build en un worktree limpio (sin artefacto
#    previo en native/dist), con las pruebas del piloto contra el dist nuevo.
```

## Salud de catálogos y selección de reemplazos

```bash
factory-claude models refresh           # CLI OpenCode + API pública OpenRouter, sin inferencia
factory-claude models health            # alertas: referencias exactas, precio, vigencia
factory-claude models list opencode-go  # lista observada de ese proveedor (JSON)
factory-claude models list openrouter  # incluye fuentes CLI y API pública
```

En Claude Code: `/factory:models refresh`, `/factory:models health` y
`/factory:models openrouter` consultan el registro y las observaciones.
`/factory:assign` prepara cambios y el canal administrativo humano conserva
la doble validación por hash, respaldo y reversión. No se autoriza ningún
modelo por aparecer en un catálogo.

El estado observado se guarda en un archivo privado, atómico, independiente
del registro SQLite (`model-catalog-health.json`, vigencia 6 h). El launcher
muestra alertas en start/doctor; refresh es explícito, no se consulta una API
en cada delegación. Go, Free, Groq y NVIDIA se observan mediante el CLI
configurado; OpenRouter se contrasta además con su API pública completa.
Ausencia del CLI es solo aviso; una observación pública fresca de OpenRouter
puede excluir temporalmente el ID exacto ausente o de precio de texto no
cero registrado como free. No elimina ni reactiva registros; las demás
restricciones FAMR permanecen. La cuota y las herramientas reales se
verifican por separado. Fallos de consulta no inventan ausencias.

Si el operador sabe que Go está agotado, puede omitirlo para el **coordinador
de esa sesión**, y elegir explícitamente otro ID gratuito de OpenRouter:

```bash
FACTORY_COORDINATOR_SKIP_GO=1 FACTORY_COORDINATOR_OPENROUTER_MODEL='proveedor/modelo:free' factory-claude start
```

Sustituye el identificador de ejemplo por uno existente, evaluado y
autorizado para los datos que vas a manejar. La selección verifica el ID
exacto y precio de texto cero por catálogo; no certifica cuota ni tool
calling. No cambia las asignaciones de los siete especialistas ni habilita
saldo. Para ellos siguen mandando FAMR y su configuración humana.

## Modalidad económica por sesión

```bash
factory-claude start --mode subscription
factory-claude start --mode free
factory-claude start --mode local
```

`inherit` (predeterminado) conserva las políticas persistidas. Las tres
modalidades explícitas añaden un techo al registro FAMR; nunca amplían sus
permisos, capacidades, clasificación de datos, preferencias de motor, cuota
ni presupuesto. El router, guardia de ejecución (incluida auditoría) y
gateway comparten la regla. La credencial efímera conserva el techo de su
sesión incluso si el gateway admite un conjunto más amplio. No permite
legacy en las modalidades explícitas.

- `subscription`: suscripción registrada y verificada, gratuitos explícitos
  y LM Studio; nunca modelos de coste conocido de pago o desconocido.
  El coordinador Go exige elegibilidad registrada y catálogo exacto;
  si no, LM Studio. La cuota restante y la configuración real de facturación
  de la cuenta no se pueden garantizar mediante el catálogo.
- `free`: solo variantes explícitas `opencode/*-free`,
  `openrouter/*:free` y LM Studio compatibles con el registro. Se excluyen
  Go, Groq/NVIDIA sin prueba de plan no facturable, modelos de pago y aliases
  ambiguos. El coordinador es local, con comprobación fresca de su ID exacto.
- `local`: solo inferencia LM Studio registrada vía loopback. Los agentes
  OpenCode quedan bloqueados si no tienen una ruta local autorizada con su
  motor. No cambia de motor automáticamente. No es un modo offline de todo
  Claude Code: las herramientas de documentación/navegación conservan sus
  políticas propias.

La modalidad no aplica ni modifica perfiles o asignaciones permanentes.
Un gateway existente con huella de configuración distinta se rechaza;
cierra primero la sesión que lo usa y, si corresponde, ejecuta
`factory-claude gateway stop` antes de iniciar otra modalidad. No se detiene
un gateway compartido automáticamente. La política restringe el cableado
normal de FAMR, no los comandos externos que el operador lance por su cuenta.
No autoriza enviar datos empresariales a proveedores externos.

## Limitaciones honestas

- Sin certificación integral; B y C bloqueados; ASE bloqueado. RC ≠ certificación.
- La delegación real demostrada en vivo es limitada (p. ej. OpenRouter gratuito verificado; Groq deshabilitado por límites que el CLI auxiliar no reconcilia; NVIDIA no habilitado por términos). Las pruebas de contrato no demuestran acceso a proveedores reales, y una respuesta real de un modelo tampoco certifica el flujo completo.
- LM Studio está habilitado en la cuenta de aceptación, con prueba local de respuesta del coordinador. La disponibilidad del servidor y una delegación completa siguen siendo verificaciones distintas.
- Hubo una aserción de orquestación intermitente (`ERR_ASSERTION 3≠2`) observada una sola vez bajo carga, no reproducida en decenas de corridas posteriores: registrada como transitorio no reproducido, sin debilitar ninguna aserción. Debe vigilarse en la aceptación.
- Se conserva un consumo histórico ambiguo que bloquea la certificación de esa corrida concreta de forma permanente: es el precio honesto de no inventar datos.

## Qué requiere tu aprobación expresa en esta cuenta

Estas acciones se ejecutaron posteriormente en la cuenta de aceptación RC8. En una instalación nueva o para cambios futuros, requieren autorización explícita:

1. **Instalación persistente en la cuenta real de Claude Code**

   ```bash
   cd opencode-software-factory && scripts/install-factory.sh
   # equivalente oficial: claude plugin marketplace add <repo> && claude plugin install factory@factory-local
   ```

2. **Habilitación canónica de LM Studio** (proveedor + modelo + `toolsVerified` + `providerPolicy` de los especialistas elegidos), solo por el canal humano `models.py` descrito en [LM Studio local](#lm-studio-local-contingencia-sin-coste). Esto cambia tu estado real: por eso no lo hizo un agente.

## Documentación técnica y modalidades anteriores

- `docs/claude-native-factory/` — registro por misiones: planificación, FAMR, auditoría, Misión X (§1–§5), cierre técnico RC6 (doc 25), Misión final operativa (doc 26), cierre de instalación RC8 (doc 27), instalación/primer uso (doc 28), configuración económica y OpenRouter por motor (docs 29–30), cierre de contingencias (doc 31) aceptación operativa definitiva RC8 (doc 32), aceptación funcional de equipo completo (doc 33), cierre de trazabilidad RC8 (doc 34), uso real Quick/Adaptive (doc 35), habilitación efectiva de desarrollo (doc 36), cierre del flujo diario con Deep final 7/7 (doc 37), transición al uso profesional con Java, seguridad y métricas (doc 38), línea base reproducible RC8 (doc 39), telemetría de huellas y detección de ciclos improductivos (doc 40), contexto selectivo de skills (doc 41), presupuestos adaptativos (doc 42), concurrencia y disponibilidad de proveedor (doc 43), validación comparativa (doc 44) y pendientes operativos (doc 45).
- `README-legacy.md` — instalación clásica de OpenCode y Control Center web, conservados como modalidad separada y alternativa de continuidad. La edición nativa es el plugin de Claude Code descrito aquí; no introduces ni necesitas otro orquestador ni otra interfaz web.
- `native/README.md` y `native/plugin/README.md` — resumen técnico del runtime y del plugin.
