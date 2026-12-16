# 38 — Transición al uso profesional RC8: sincronización del plugin, perfil económico por proyecto, proyecto Java, laboratorio de seguridad y métricas

> Fecha: 2026-12-16 · Base: RC8 `e9f61bf` · Sin RC9 ni ASE · Sin modelos de
> pago (Ember free / LM Studio local, coste marginal $0) · Canónico intacto
> (`4108b88c1f36f8c4…`, verificado tras cada fase) · Evidencias privadas en
> `~/.local/state/factory-integration-backups/` (fuera del repo, con
> SHA256SUMS, sin secretos ni hashes de credenciales).

## Fase 1 — Cierre operativo

### Deriva de instalación (102/110) y sincronización

Ruta efectiva de instalación (mecanismo oficial): marketplace local
`native/dist` → caché versionada
`~/.claude/plugins/cache/factory-local/factory/0.1.0-rc.8` (111 archivos;
110 de contenido + `inventory.json`). Ocho archivos de contenido diferían
del artefacto (los cambiados por `e974546`/`c0fb1de`): `claude plugin update`
con la **misma versión** es un no-op silencioso y la caché conservaba la
copia anterior (`delegate.mjs` instalado `bb605fbe…`).

Procedimiento correcto aplicado: respaldo privado de la caché anterior
(`plugin-cache-factory-0.1.0-rc.8-pre-sync-20261215/`, con SHA256SUMS),
`claude plugin uninstall --keep-data` + `claude plugin install
factory@factory-local` (recopia forzada en la misma versión) y verificación:
**111/111 hashes idénticos** artefacto↔instalado. `scripts/install-factory.sh`
corregido para resincronizar así siempre (antes confiaba en `plugin update`).

### Evidencia Deep final preservada

Copia privada persistente de la ronda `93ddb259…` (antes solo en el clon
temporal): `acceptance-deep-final-93ddb259/` con eventos (74), agentes 7/7,
reservas del gateway del thread, intentos, credenciales sin `token_hash`,
manifiestos del harness (inicial y final) y proyecto final.

### Perfil económico por proyecto (snapshot `projectProfile=null` explicado)

La ronda Deep no activó su proyecto (`/tmp/.../project2` sin fila de
activación), por eso `source=agent_assignments`. Verificación funcional en
el clon (sin inferencia): `project-activation activate --project <proyecto2>
--profile economic` + `start_run` ⇒ snapshot
`source=agent_assignments+project_profile`, `projectProfile=economic`
con overlay aplicado a 6/7 agentes (el 7.º ya coincidía) y tabla global
`agent_assignments` byte-idéntica antes/después. En la sesión cotidiana el
mismo resultado se obtiene con `/factory:activate`; las rondas Java y Seclab
de abajo ya corrieron con el overlay económico activo (confirmado en sus
snapshots). Nada global fue modificado.

## Fase 2 — Proyecto Java representativo (Spring Boot + Gradle, hexagonal)

Proyecto sintético independiente en `/tmp/factory-java-demo` (evidencia
privada en `acceptance-java-final-e8d06666/`): Spring Boot 3.3.5, Java 17,
Gradle wrapper 8.14.5; paquetes `domain` (Order, PricingService),
`application` (puerto `OrderRepository`, `PlaceOrderService`), `adapters/in`
(OrderController REST), `adapters/out` (InMemoryOrderRepository), `config`
(AppConfig). Defecto reproducible: el descuento del 10% «al alcanzar 1000.00»
usaba `>` estricto, así que el borde exacto pagaba 1210.00 en vez de 1089.00
(2 tests rojos sobre 4; compila).

**Skills realmente cargadas por el coordinador** (lectura completa de los
SKILL.md en esta sesión): `project-discovery`, `implementation-plan`,
`spring-boot-architecture`, `systematic-debugging`, `test-and-repair`,
`java-build-quality`, `independent-review`, `metric-collector`. Su contenido
se suministró a cada especialista como checklist exigible en la instrucción
y formato de salida (los especialistas sandbox no cargan skills por sí
mismos: el adaptador Claude fija `skills:[]` y el serve OpenCode no adjunta
el catálogo `.opencode/skills`; esa frontera queda registrada, no disimulada).

Flujo cotidiano con perfil económico activado y grants `ro`/`rw` humanos:

- **Intento 1** (`ca7cd618…`, sin overlay por error de citado del coordinador):
  5/7 succeeded (build corrige el borde, implementer añade el test 999.99,
  Gradle 5/5 tras las ediciones); el reviewer Claude falló con consumo
  liquidado: el upstream Ember free devolvió **429** y el gateway aplicó
  cooldown de proveedor (5 min) — `settled_unknown` conservado, sin reintento.
  Cerrada `failed/achieved/passed`.
- **Ronda final** (`e8d06666…`, proyecto restaurado a su baseline por el
  coordinador, perfil económico activo, pausas entre delegaciones Claude):
  **7/7 succeeded**, telemetría conocida en todos. Arquitectura evaluada por
  architect+reverse (discovery/plan/inventario hexagonal con rutas);
  implementación efectiva bajo bwrap (build: `>`→`>=` solo en
  `PricingService.java`; implementer: test del borde inferior); compilación
  real del coordinador `./gradlew clean test` → **5/5 OK** antes/después con
  manifiesto (`build-evidence.json`: comando, hashes, ids, exit, duración;
  `metrics.json` formato metric-collector); 6 handoffs; tester dictaminó
  sobre la evidencia; reviewer **Correcto** y árbitro **Apto** (libres).

## Fase 3 — Laboratorio de seguridad aislado

Proyecto sintético `/tmp/factory-seclab` (evidencia privada en
`acceptance-seclab-cdf7aead/`): app Python con 5 defectos intencionales;
credenciales falsas de laboratorio. Nunca se ejecutó en producción ni se
transfirieron secretos (los únicos secretos son literales dummy del lab).

- **Detección:** Bandit (security-scan): 6 hallazgos (B105×2 secretos, B324×2
  MD5, B608 SQLi, B307 eval). pip-audit (dependency-audit): 26 vulns
  (requests 2.28.1: 8; urllib3 1.26.10: 18). Auditoría de integrador
  (security-audit, modo guía): límites de confianza y confirmación línea a
  línea por architect+reverse.
- **Validación segura:** copia desechable en scratch ejecutada **dentro de
  bwrap** sin red: el payload `' OR '1'='1` devolvía la fila `alice` y
  `eval` calculaba; lo que el código hace quedó demostrado sin ejecutar
  nada en el host.
- **Remediación delegada (sandbox rw):** build parametrizó la consulta,
  PBKDF2-HMAC-SHA256, evaluador seguro con `ast`, secretos desde entorno;
  implementer fijó `requests==2.33.0`, `urllib3==2.8.0`, `pyyaml==6.0.1`.
- **Revalidación:** tests 3/3, Bandit **0**, pip-audit **0 vulns** (26→0),
  bwrap posterior: payload → `None`, `__import__` rechazado, password
  buena/mala correctas. Ronda `cdf7aead…`: **7/7**, reviewer CORRECTO,
  árbitro APTO.
- **Certificación:** evaluada según criterios vigentes y **no otorgada**
  (`certification:"not-granted"`, como en todo cierre de la fábrica). La
  remediación/revalidación del lab no equivale a certificación: ningún
  control fue relajado para obtenerla.

## Fase 4 — Continuidad, status, reverse-engineering representativo y métricas

- **Status (skill `status`, ejecutada):** `project-activation status` en
  Java y Seclab (activados, perfil economic, 5 proveedores habilitados,
  gateway registrado); `pilot_status` del planner: modo
  `experimental-read-only`, 14 capacidades disponibles, 3 pendientes
  (autorizaciones de ejecución real y adaptador productivo Claude),
  `authorizesExecution:false`. Frontera documentada por la propia skill:
  Context7 adjunto sin despacho certificado del hijo Claude; Playwright/REA
  no adjuntos a especialistas sandbox.
- **Continuous-workflow + reverse-engineer-anything:** ronda `d9604d2e…`
  (reverse, succeeded) de continuación sobre la ronda Java `e8d06666` con
  contexto de continuidad: reconstruyó constantes, condición de borde
  (`iflt` ⇒ ≥), orden de cálculo y redondeo de `PricingService.total`
  leyendo **solo** el volcado `javap` y el inventario del JAR (sin `src/`),
  con entrega en el formato de la skill (instrucción, evidencia nueva,
  relación con la ronda previa, decisiones vigentes, pendientes,
  motor/handoffs). REA no está adjunto como MCP a especialistas (frontera
  ya conocida); el análisis de artefacto se hizo sobre desensamblado como
  soporte, sin ejecutar el JAR objetivo.

### Métricas (de los eventos de uso; coste marginal $0 en Ember free/local)

| Ronda | Agentes | Entrada | Salida | Reasoning | Caché leída | Repeticiones `toolCalls` |
|---|---|---|---|---|---|---|
| Deep 93ddb259 | 7/7 | 19 911 | 4 166 | 1 342 | 71 312 | 13 |
| Java e8d06666 | 7/7 | 38 734 | 15 464 | 2 991 | 149 900 | 26 |
| Seclab cdf7aead | 7/7 | 101 975 | 20 165 | 18 974 | 493 180 | 67 |
| Fase4 d9604d2e | 1/1 | 3 278 | 2 139 | 2 463 | 22 724 | 4 |

- Arranque OpenCode (`startupMs`): 174–192 ms en 13 delegaciones;
  `sessionMs` 13–16 ms; el coste está en `inferenceMs` (5–96 s).
- Tiempos por especialista (coordinador): Java final 31,3/16,5/9,5/13,6/12,5/
  27,3/6,1 s; Seclab 20,5/11,5/55,6/107,7/11,5/28,5/5,8 s.
- Contexto suministrado: entrada Claude dominada por system+definiciones
  (5–22k por delegación); reservas del gateway por ronda (credenciales
  Claude): Java 13 settled, Seclab 12 settled, Deep 7 settled en la
  extracción por credencial del clon.

### Oportunidades de optimización (identificadas, NO implementadas)

1. **Repetición de herramientas:** implementer en Seclab hizo 46 `grep`
   (45 repeticiones) en 107,7 s con 349k de caché leída: un límite de
   repetición por herramienta o consigna anti-bucle en el prompt del rol
   reduciría el mayor coste observado sin tocar arquitectura.
2. **Ráfagas al tier free:** el 429 con cooldown de 5 min del intento Java 1
   sugiere pausado adaptativo entre delegaciones Claude del mismo proveedor
   (hoy manual: 10–20 s) o preferencia de contingencia local cuando el
   proveedor entra en cooldown (sin cambiar preferencias canónicas).
3. **Salida del architect:** 5,8k tokens de salida en planes (Java) frente a
   0,6–1,2k en el resto: acotar la entrega del plan a secciones cerradas
   bajaría latencia sin perder evidencia.
4. **Caché OpenCode muy variable** (8k–349k por delegación): el contexto
   reenviado por turno domina; instrucciones más cortas y lecturas acotadas
   por ruta (ya disciplinado) son la palanca principal.

## Verificación y estado

- Plugin instalado sincronizado 111/111; `install-factory.sh` corregido.
- Canónico intacto tras todas las fases; 27 favoritos, 7 asignaciones,
  16 skills y 9 MCP sin cambios; Autogestión Back intacto y jamás transferido.
- Suites no re-ejecutadas en esta fase (sin cambios de código de la fábrica
  salvo el script de instalación, verificado con `bash -n` y `--dry-run`);
  las últimas cifras vigentes son 92/92 piloto, 678+22 orquestación (doc 37).
- Pendiente de optimización: aplicar (con su propio gate) las oportunidades
  de §Fase 4; la fábrica queda en uso profesional sobre proyectos reales.
