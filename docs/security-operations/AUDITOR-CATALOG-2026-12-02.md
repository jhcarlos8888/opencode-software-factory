# Catálogo reutilizable de capacidades del Auditor — 2026-12-02

## Cambios

- Catálogo separado de diagnósticos: 12 recetas cerradas para ayuda y
  versiones de OpenCode, Claude Code, Node.js, Python, jq, Git, Java y
  Javac. Se anuncian solo ejecutables comprobados. En este equipo hay
  10 disponibles; Java y Javac no se comprobaron en las rutas instaladas.
  Los diagnósticos nuevos requieren llamada nativa exacta, raíz canónica,
  ejecutable y ubicación verificados. No se autoriza por comodines.
- Se conserva la receta histórica exacta de versiones de ambos motores;
  la política anterior no se sustituye por una concesión general.
- Siete recetas explícitas de verificación/construcción: npm typecheck,
  verify, check, build, Python unittest, Maven y Gradle. Estas operaciones
  ejecutan código del proyecto, no son lecturas ni un sandbox de SO.
  Las nuevas autorizaciones del Tester requieren orden explícita de la ronda
  o declaración independiente AUDITOR_TEST_COMMAND, perfil efectivo
  compatible, manifiesto/wrapper y evidencia nativa. Una autorización
  de build no habilita automáticamente npm test. Los wrappers y scripts
  deben pertenecer a un proyecto confiable; modo offline no es aislamiento.
- Campo independiente de alcance: selección desde el formulario y
  validación backend. No se hereda a rondas nuevas ni se activa desde
  informes de modelos. Se rechazan contradicciones de ejecución y
  comandos arbitrarios. Se conserva la autoridad de pruebas anterior.
- Registro de diagnósticos reutilizables del Tester automático por
  proyecto/motor. Preparación preventiva desde el formulario, sin
  activar concesiones; aprobación individual explícita por 30 días,
  revocación y revalidación. Repetir preparación no reactiva revocados.
- Inventario histórico por familias y estados, sin copiar argumentos
  desconocidos ni secretos a la vista de clasificación.
- Panel independiente accesible antes de una ejecución.
- La protección depende del usuario y entorno local confiables; no es
  aislamiento frente a procesos maliciosos del mismo usuario. No concede
  shell a los agentes de solo lectura ni cambia auditorías source-only.

## Verificación

- 617 API + 22 Node + 25 Python = 664 pruebas PASS; typecheck, build,
  auditoría de dependencias, procedencia y validadores oficiales de
  Cloudflare, self-test del instalador PASS.
- Replay de la solicitud nativa histórica de opencode --help de
  87df4f21-e731-477c-8d8a-bde27bd23a62: auto; sin evidencia nativa: no auto.
- Playwright contra servidor y SQLite aislados: 10 propuestas preventivas,
  aprobación y revocación real, preparación idempotente, checkbox de
  pruebas por ronda, rechazo de solicitud sin metadatos de navegador,
  cero errores JavaScript. 62 ejecuciones y 7 asignaciones conservadas.
  El servidor aislado se detuvo; evidencias privadas fuera de Git.
- No se lanzaron nuevas inferencias de agentes. No se certificó en vivo
  una nueva ejecución de Java/Maven/Gradle ni Python contra proyectos
  reales; se verificaron sus contratos y casos negativos.
- La certificación Standard completa de cobertura de seguridad sigue
  siendo una actividad separada; no se modificaron auditorías históricas.

Build: sha256:0e7362e791667bd5d93e359d3fb47cc67b877a3c57d65d4137833c81dbf4c47c.
Respaldo de producción: service-backups/control-center.before-auditor-catalog-20261202-094503.sqlite (0600).
