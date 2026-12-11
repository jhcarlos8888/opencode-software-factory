# Software Factory — Claude Native Edition (incremento 0.2)
Experimental, no desplegado. Base fcfbd89; el flujo existente y la UI permanecen como referencia/rollback. Claude Code dirige el piloto; no se ejecuta un segundo orquestador. El MCP planner reutiliza planTask, adaptiveRosterFromPlan y deriveWavePlan del backend real. El filesystem reutiliza el servidor existente sin cambios. Siete subagentes consultivos con contrato íntegro adaptado de .opencode/agents (formatos de entrega, HANDOFF-ID, estados finales del reviewer, disciplina de comandos; permisos traducidos, no copiados) usan únicamente el MCP de lectura; tester e implementer entregan propuestas no aplicadas. Tres comandos de solo lectura: /factory:plan, /factory:review, /factory:status. Trece skills originales y sus referencias se conservan como catálogo explícito, no como instrucciones automáticas. No se cargan hooks ni se amplían permisos. No hay instalación global, acceso a SQLite activa ni llamadas reales a modelos en la compilación. El inventario y la matriz de paridad viven en docs/claude-native-factory/.
## Build
Desde raíz: python3 native/build.py (requiere dependencias de control-center instaladas localmente, esbuild del lockfile). Alternativa de desarrollo: --esbuild /ruta/verificada/esbuild. El artefacto generado native/dist/factory es descartable y el builder no sobrescribe uno existente.
python3 native/test_pilot.py
claude plugin validate native/dist/factory --strict
## Frontera
No usar este piloto para modificar proyectos reales. El plugin NO impone por sí solo lectura al hilo principal de Claude Code: los permisos nativos siguen vigentes; no equivale a la protección del Auditor. Para una prueba de consulta usar proyecto temporal y una sesión en plan/solo lectura con herramientas de escritura/shell denegadas, sin autorización automática.
## Próximo incremento
1. Auditar base adaptativa por separado; no promoverla por herencia.
2. Extraer fachada de servicios existente con autoridad de alcance verificada y SQLite aislada; integrar run ledger, recibos, permisos, cancelación y handoffs. Un coordinador por ejecución; no lanzar el flujo completo desde cada subagente.
3. Adaptar Auditor determinista a hooks de Claude Code con pruebas negativas y fail-closed, sin inferir autorización del prompt. Certificar todas las rutas y comportamiento ante fallos antes de habilitar escritura o tester.
4. Exponer OpenCode mediante adaptador del backend existente, no shell libre ni --auto; control de permisos, cwd, timeout, cancelación, eventos estructurados, presupuesto, identidad y evidencia. Ningún gasto o cambio automático de proveedor.
5. Perfiles separados Anthropic/OpenCode Go, configuración sin secretos, modelPicker solo si compatible, validar modelos y SDK. Conservar asignaciones actuales.
6. Certificar todos los flujos, seguridad, continuidad, trazabilidad y rendimiento; después decidir retirar UI como requisito, no borrar código histórico.

## Decisiones y estado de verificación (2026-12-11)
- La rama nativa parte de un candidato adaptativo, no de una versión certificada en producción.
- Las definiciones originales de agentes siguen intactas en .opencode/agents; las adaptaciones nativas son deliberadamente consultivas y no pretenden ser aún equivalentes a sus contratos completos.
- Los MCP se exponen sin credenciales y sin dependencia de una UI; el planificador reutiliza código real, no otra clasificación LLM. Las olas que devuelve son sugerencias de planificación, no una orden de ejecutar ni una autorización.
- Los 13 directorios de skills se conservan íntegros bajo reference, con inventario SHA-256. Sus wrappers requieren invocación explícita. Falta adaptar los procedimientos que dependen de herramientas específicas del flujo tradicional; no se da por certificada su ejecución nativa.
- Validación local: 3 grupos de pruebas Python (inventario, protocolo del planificador, filesystem con lectura válida y rechazos de traversal, secreto y escritura); plugin validate --strict reconoce 7 agentes, 16 skills y 2 servidores, PASS. Aviso de catálogo: falta icono (no necesario para uso local). No se hicieron llamadas a modelos ni se certificó el namespace efectivo de los tools en una sesión real.
- El artefacto local se construyó con esbuild ya instalado en el worktree adaptativo, consultado únicamente para compilar. Para reproducibilidad independiente, instalar dependencias del lockfile en el worktree nativo y usar el builder sin esa ruta auxiliar.
- El nuevo código no activa hooks, permisos, ni servicios automáticamente.
