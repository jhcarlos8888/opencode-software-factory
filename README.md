# Software Factory — Claude Native Edition

Software Factory convierte Claude Code en una fábrica de ingeniería multiagente y multiproveedor: planificación adaptativa, siete especialistas, auditor determinista por hooks, enrutador de modelos FAMR con gateway local, presupuestos vinculantes y una interfaz web de control. Claude Code sigue siendo el único coordinador; no hay un segundo orquestador ni otra interfaz web paralela.

**Estado:** experimental **0.1.0-rc.7** (Misión final operativa). **No certificado integralmente**: la certificación por componentes deja B (contingencia multiproveedor) y C (auditoría/remediación) bloqueados, y **ASE permanece bloqueado** hasta satisfacer sus criterios de entrada. RC7 mejora la experiencia operativa (instalación, activación por proyecto, asistente guiado, LM Studio local); **el incremento de versión no es una certificación**.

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

Dentro de Claude Code, `/factory:doctor` verifica la instalación. Para revocar: `claude plugin uninstall factory@factory-local` y elimina el enlace `~/.local/bin/factory-claude` si ya no lo usas. Opciones del instalador: `--skip-plugin` (solo artefacto + enlace) y `--force-link` (reemplaza un enlace existente distinto).

> En la cuenta donde se desarrolló RC7, la instalación persistente en la cuenta real **no se ejecutó**: se verificó en un `HOME` aislado y quedó preparada para tu aprobación (ver [más abajo](#qué-requiere-tu-aprobación-expresa-en-esta-cuenta)).

## Activar un proyecto

La fábrica se activa **por proyecto**, en la BD persistente compartida (`factory_project_activations` en la misma SQLite del estado canónico; solo datos declarativos no sensibles):

```bash
cd /ruta/a/tu/proyecto && claude
/factory:activate            # recorrido guiado (Etapas A–G)
/factory:activate quality    # o directamente con un perfil
/factory:deactivate          # revierte conservando perfil y preferencias
```

- `/factory:activate` descubre el proyecto (manifiesto, build, tests), propone un perfil (`economic` por defecto recomendado, `balanced`, `quality`, `custom`) y deja la activación registrada con la **raíz canónica** del repo: da igual lanzarlo desde un subdirectorio; los worktrees enlazados de Git comparten la activación de la raíz principal; los proyectos sin Git se activan por su propia ruta.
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
5. **Aplicación**: solo cuando **tú** ejecutas en tu terminal la CLI humana transaccional (`models.py export → editar → import --apply --expect-hash`). Sin tu gesto manual, ningún cambio de proveedor/modelo/asignación queda aplicado.

## Uso diario

Patrón habitual dentro de Claude Code, en un proyecto activado:

1. Describe la tarea: la planificación adaptativa (Quick / Adaptive / Deep) propone equipo y alcance; la precedencia crítica (equipo completo o auditoría integral) siempre anula Quick.
2. Los especialistas trabajan como subagentes consultivos; el coordinador (tú, en la sesión principal) decide.
3. `/factory:status` (skill) resume estado: activación del proyecto, runs, consumo y cuellos conocidos.
4. Para auditar: `/factory:audit` o el flujo de certificación (`/factory:certify`) solo cuando la evidencia lo sostenga (ver [Auditoría y certificación](#auditoría-y-certificación)).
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

## LM Studio local (contingencia sin coste)

LM Studio puede actuar como proveedor local gratuito tras el gateway, sin clave y **solo en loopback** (`127.0.0.1`); un upstream no-loopback descarta el proveedor (fail-closed). El gateway envía el ID desnudo del modelo y usa el `usage` que el servidor LM Studio realmente devuelve si lo devuelve (no se inventa telemetría).

Verificado en RC7 sobre una **copia aislada** del estado (el canónico quedó intacto y sigue deshabilitado): identidad servida, streaming con usage liquidado, y llamadas a herramientas (`tool_use`) a través del gateway. El sondeo directo además confirmó que el modo JSON estricto tipo OpenAI devuelve HTTP 400 en ese servidor; el gateway no envía `response_format`, así que no bloquea la delegación.

Para habilitarlo en **tu** máquina (paso humano, cuando tú lo apruebes):

1. Arranca LM Studio, carga el modelo y pulsa *Start Server* (puerto 1234 por defecto).
2. Exporta la configuración y edítala: proveedor `lmstudio` → `enabled: true`; modelo → `status: enabled`, `capabilities: {tools: true, streaming: true}`, y en `eligibility` añade `"toolsVerified": true` (solo tras comprobar herramientas de verdad); en `agentPrefs` de los especialistas que lo usarán pon `"providerPolicy": "local-only"` (o `subscription+free`, que incluye `local`).

   ```bash
   python3 native/models.py export --state-dir ~/.local/state/factory-gateway --out /tmp/factory-models.json
   # edita los campos anteriores en /tmp/factory-models.json
   python3 native/models.py import --state-dir ~/.local/state/factory-gateway --file /tmp/factory-models.json
   python3 native/models.py import --state-dir ~/.local/state/factory-gateway --file /tmp/factory-models.json --apply --expect-hash <HASH_DEL_PREVIEW>
   ```

3. Arranca el gateway (el lanzador detecta loopback y no exige clave para LM Studio):

   ```bash
   FACTORY_GATEWAY_PROVIDERS=lmstudio scripts/run-factory-gateway.sh
   ```

Si el servidor está apagado o el modelo no está cargado, el gateway simplemente no lo ofrece: sin telemetría inventada.

## Auditoría y certificación

- El contrato es el **resultado terminal** auténtico (finish_reason/result del SDK o respuesta completa del proveedor): narraciones intermedias no cuentan como resultado.
- La certificación exige evidencia positiva completa (cobertura, identidad observada y consumo íntegramente conocido y reconciliado). **Jamás** se declara PASS por datos declarativos, ausencia de filas ni filas retrospectivas fabricadas.
- Estado actual: núcleo y componentes con verificación de contrato extensa, pero **sin certificación integral**; quedan bloqueados B (contingencia multiproveedor real) y C (auditoría/remediación con cobertura completa). Hasta cerrarlos, **ASE está bloqueado** y el desarrollo se detiene en la aceptación operativa del propietario.
- La auditoría Claude real llegó a producir hallazgos parciales en intentos acotados, pero quedó `incomplete` (presupuesto de validación, cooldown de proveedor free, consumo desconocido puntual): sin cobertura completa ni consumo conocido no hay remediación ni certificación.

## Seguridad

- Hooks del auditor: PreToolUse **fail-closed** (si el auditor no puede evaluar, bloquea) y recibos PostToolUse. Esto endurece la sesión; no equivale por sí solo a una sandbox.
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
python3 -m pytest native/test_pilot.py -q                                   # 71/71
python3 -W error::ResourceWarning -m unittest native.test_pilot              # 71/71 OK
python3 scripts/provision-provider-secrets.test.py                           # 8/8 OK
bash scripts/verify-factory.sh                                               # estricto, PASS (×2)
(cd control-center && npm run verify)                                        # orquestación 687 ✔ + tipos + estricto
claude plugin validate --strict                                              # artefacto y marketplace, PASS
```

El artefacto se reconstruye sin reutilizar restos de versiones anteriores:

```bash
rm -rf native/dist && python3 native/build.py
```

## Limitaciones honestas

- Sin certificación integral; B y C bloqueados; ASE bloqueado. RC ≠ certificación.
- La delegación real demostrada en vivo es limitada (p. ej. OpenRouter gratuito verificado; Groq deshabilitado por límites que el CLI auxiliar no reconcilia; NVIDIA no habilitado por términos). Las pruebas de contrato no demuestran acceso a proveedores reales, y una respuesta real de un modelo tampoco certifica el flujo completo.
- LM Studio quedó probado sobre una copia aislada del estado; su habilitación canónica es un paso humano pendiente de aprobación (ver siguiente sección).
- Hubo una aserción de orquestación intermitente (`ERR_ASSERTION 3≠2`) observada una sola vez bajo carga, no reproducida en decenas de corridas posteriores: registrada como transitorio no reproducido, sin debilitar ninguna aserción. Debe vigilarse en la aceptación.
- Se conserva un consumo histórico ambiguo que bloquea la certificación de esa corrida concreta de forma permanente: es el precio honesto de no inventar datos.

## Qué requiere tu aprobación expresa en esta cuenta

Estas dos acciones **no se ejecutaron** al desarrollar RC7 (se verificaron en entornos aislados) y requieren tu orden explícita:

1. **Instalación persistente en la cuenta real de Claude Code**

   ```bash
   cd opencode-software-factory && scripts/install-factory.sh
   # equivalente oficial: claude plugin marketplace add <repo> && claude plugin install factory@factory-local
   ```

2. **Habilitación canónica de LM Studio** (proveedor + modelo + `toolsVerified` + `providerPolicy` de los especialistas elegidos), solo por el canal humano `models.py` descrito en [LM Studio local](#lm-studio-local-contingencia-sin-coste). Esto cambia tu estado real: por eso no lo hizo un agente.

## Documentación técnica y modalidades anteriores

- `docs/claude-native-factory/` — registro por misiones: planificación, FAMR, auditoría, Misión X (§1–§5), cierre técnico RC6 (doc 25) y Misión final operativa (doc 26, con la matriz objetivo-vs-real).
- `README-legacy.md` — instalación clásica de OpenCode y Control Center web, conservados como modalidad separada y alternativa de continuidad. La edición nativa es el plugin de Claude Code descrito aquí; no introduces ni necesitas otro orquestador ni otra interfaz web.
- `native/README.md` y `native/plugin/README.md` — resumen técnico del runtime y del plugin.
