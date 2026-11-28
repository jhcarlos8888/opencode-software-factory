# Cierre de mejoras — 28 de noviembre de 2026

## Auditor y continuidad operativa

- Autorizaciones persistentes SQLite por proyecto canónico, motor y Tester
  automático con perfil efectivo approval-required. Vocabulario cerrado:
  versiones de herramientas y metadatos Git concretos. No se recuerdan
  permisos de ejecución de código, scripts, edición, comodines, rutas externas
  ni roles manuales/de solo lectura. La concesión no invalida bloqueos de la
  política y se revalida contra la llamada nativa y configuración Git actual.
- Propuestas históricas de aprobaciones exactas: importación idempotente,
  sin convertir historial en prueba nativa ni en permiso activo. 456
  decisiones examinadas y dos propuestas al desplegar. Comandos desconocidos
  se agrupan con contenido redactado. UI permite aprobar explícitamente por
  30 días, revocar, actualizar inventario y consultar integridad SQLite.
- El endpoint de administración requiere una acción explícita desde el
  formulario local de mismo origen. Esto no equivale a un sandbox de
  sistema operativo ni protege frente a procesos maliciosos del mismo usuario.
  Revocar una concesión persistente no deshabilita una autorización basal
  independiente que ya esté contemplada en la política.
- Las solicitudes humanas de rondas ordinarias tienen un temporizador de
  300000 ms por defecto, configurable mediante FACTORY_HUMAN_WAIT_TIMEOUT_MS
  (1000 a 3600000 ms). Si el usuario está respondiendo existe gracia acotada
  de 30 s. El vencimiento cancela la ronda sin conceder permisos ni reiniciar
  automáticamente; se preserva el historial. No se emplean agentes de
  monitorización. Auditorías y revalidación focalizada conservan sus propios
  límites. Una nueva ronda debe ser iniciada por el operador.
- Diagnóstico de SQLite: apertura read-only de la BD fija de la fábrica, sin
  aceptar SQL ni rutas arbitrarias. Conteos, quick_check y foreign_key_check.
- El Tester automático reconoce la instrucción positiva de ejecutar el
  comando exacto node --test o npm test, no las variantes con argumentos
  adicionales. Sigue comprobándose el manifiesto y el alcance.

## Security Operations

- Presupuesto: los verificadores ya comprometidos con candidatos y registros
  pendientes se descuentan antes de financiar otra ola o lote de hunters.
  El cálculo mantiene el límite global y reserva para críticos. No convierte
  una insuficiencia de presupuesto en cobertura certificada.
- Fronteras: se normaliza solo sintaxis de cadenas simples de símbolos;
  se mantiene la frontera declarada del candidato en lugar de heredar siempre
  la del hunter. No se igualan automáticamente subsistemas ni textos libres.
- Los informes agrupan rutas de evidencia exactamente iguales para revisión
  conjunta, sin fusionar veredictos o borrar fingerprints. La consolidación
  automática sigue requiriendo identidad completa de la hipótesis y evidencia.
  Las afirmaciones no idénticas del run f4c5de62 se conservan; no se declara
  que estén deduplicadas. El histórico de auditorías no se reescribe.
- Se acepta un único bloque JSON final delimitado explícitamente incluso
  después de prosa con llaves de código; no se reparan salidas truncadas,
  JSON inválido ni respuestas con bloques ambiguos. Caso real: el hunter
  f4c5de62-10-8be1477a tenía un bloque JSON válido precedido por llaves de
  código. El verificador f4c5de62-17-ede8102d devolvió JSON realmente inválido
  al final; permanece como gap y no se reconstruye artificialmente.
- El presupuesto de una nueva auditoría se calcula con unidades de búsqueda
  y candidatos separados; no se elimina cobertura por forzar un límite.

## Verificación y despliegue inicial

- 605 API + 22 Node + 25 Python = 652 pruebas PASS; npm run verify,
  typecheck, auditoría de dependencias, procedencia Cloudflare, registro de
  siete agentes, self-test de instalador y build PASS.
- Build instalado: sha256:b802f384b665420baec474b8fdaa1554fe6f4087cc3c3483a7a883a82b5ba1d3.
- Respaldo consistente SQLite: service-backups/control-center.before-persistent-auditor-20261128-113351.sqlite (0600).
- Tras reinicio: runtimeMatchesDisk=true. 22 tablas previas idénticas;
  claude_provider_preferences solo cambió updated_at (provider opencode-go
  intacto). 58 ejecuciones, 7 asignaciones, 5 auditorías, 1 remediación
  verified_fixed, quick_check=ok y 0 violaciones FK.
- UI real: apertura del registro, inventario histórico y consulta SQLite
  confirmadas vía Playwright. Evidencias privadas fuera de Git en
  persistent-auditor-cert-20261128-_35qxntq.
- Regresión tradicional: run b41e950f-1caa-4bc1-b1e4-d304aabeabcd iniciado
  mediante formulario real, sobre copia sintética privada del estado inicial
  con tests deliberadamente fallidos. Resultado terminal se documentará
  al verificarse, no se presupone.

## Regresión tradicional real y corrección final del Auditor

- Run b41e950f-1caa-4bc1-b1e4-d304aabeabcd: succeeded, seis agentes
  completaron sus fases; Reverse omitido por el plan. El laboratorio partía
  de tres pruebas fallidas de cuatro; solo cambió src/text.js y una
  comprobación independiente confirmó 4/4 PASS.
- En esa ronda el operador autorizó individualmente npm test, git status
  --porcelain, git diff --stat y git diff -- src/text.js, tras comprobar
  comando, raíz, manifiesto y cambio. No se concedieron comodines.
- Se corrigió la interpretación de una cláusula negativa dirigida solo al
  Implementador: no anula la autorización positiva independiente del Tester.
  Las negaciones dirigidas al Tester y las ambiguas continúan sin autorizar.
- Se admite git diff -- archivo solamente con rutas regulares explícitas
  dentro de la raíz canónica y las comprobaciones Git existentes.
- Run de regresión 5cc941a8-7bc4-4cdf-986c-d3e00c056343: Tester completó
  npm test, git status --porcelain, git diff --stat y git diff -- src/text.js,
  cada comando nativo con exitCode=0 y autoaprobación registrada; ninguna
  decisión humana durante QA. No se amplió la política para otros comandos.
- La clasificación de ese run convocó seis agentes por confundir el nombre
  «Implementador» con el verbo implementar. La regresión determinista del
  planificador ahora selecciona únicamente Tester y Build para esa misma
  instrucción, sin otorgar escritura; una orden positiva de implementación
  conserva el equipo correspondiente.
- Verificación final: 607 API + 22 Node + 25 Python = 654 PASS, typecheck,
  build, validadores Cloudflare, dependencias y self-test del instalador PASS.
- UI real: aprobación de una propuesta Git del laboratorio, estado activo,
  revocación y persistencia de la revocación tras reinicio comprobadas.
  Petición de administración sin metadatos de navegador rechazada (403).
  No se activaron concesiones persistentes en proyectos reales.
  El consumo de una concesión persistente y el vencimiento del temporizador
  se verificaron mediante pruebas automatizadas, no mediante una nueva
  ejecución facturable que forzara esos casos.
- La auditoría Standard previa permanece incompleta. Su ledger de 21
  unidades contiene 15 unidades de búsqueda y 6 candidatos. Con cuatro
  reconocimientos, 15 hunters, dos críticos y doce verificaciones, la
  estimación del mismo alcance asciende a 33 invocaciones, sin reintentos
  ni olas adicionales. No se lanzó otra auditoría con el tope de 24 ni se
  eliminaron unidades para simular una certificación total. Los dos
  validadores del resultado histórico pasan, pero no acreditan cobertura
  completa. Se mantienen separados los registros no idénticos.

## Cierre operativo

- Segunda ronda: succeeded, seis agentes terminados y Reverse omitido, cero decisiones humanas en toda la ejecución. El resumen de los agentes contiene observaciones, no un veredicto de auditoría de seguridad.
- Respaldo SQLite final: service-backups/control-center.before-planner-final-20261128-114509.sqlite (0600).
- Salud tras instalar la última corrección: {"status": "ok", "service": "Factory Control Center API", "factoryRoot": "/home/jcherre/.local/share/opencode-software-factory", "database": "SQLite", "build": {"status": "ok", "runtimeMatchesDisk": true, "runtimeBuildId": "sha256:f86834e0078819bfba7b0fe0151eb9eb334ef1d0e067cda4797c02ad729a4a86", "artifactBuildId": "sha256:f86834e0078819bfba7b0fe0151eb9eb334ef1d0e067cda4797c02ad729a4a86", "generatedAt": "2026-11-28T16:42:58.711Z", "verification": "matched"}}
- Integridad: 60 ejecuciones, siete asignaciones, cinco auditorías, una remediación verified_fixed, quick_check=ok, cero violaciones FK. Sin ejecuciones activas; tablas anteriores preservadas salvo metadata de preferencia o recuento histórico de propuestas.
- Máximo de doce invocaciones de certificación tradicional respetado (dos rondas de seis). No se cambiaron las asignaciones de modelos ni se fusionó master.
