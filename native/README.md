# Software Factory — Claude Native Edition (incremento 0.18)
Experimental, no desplegado. Base fcfbd89; el flujo existente y la UI permanecen como referencia/rollback. Claude Code dirige el piloto; no se ejecuta un segundo orquestador. Cinco servidores MCP: filesystem (lectura segura reutilizada), planner (planificador adaptativo determinista + detección de intención), ledger (persistencia aislada con run ledger, procedencia declared/runtime/observed y redacción), delegate (preparación y ejecución controlada de OpenCode auxiliar; proveedor real bloqueado) y audit (orquestador real de auditoría de seguridad en simulación determinista; ejecución real bloqueada). Siete subagentes consultivos con contrato íntegro; tester e implementer entregan propuestas no aplicadas. Skills nativas /factory:plan y /factory:status; comandos /factory:build, /factory:test, /factory:review, /factory:resume, /factory:reverse, /factory:security, /factory:doctor y /factory:config. Auditor determinista vía hooks: matcher universal, decisión ask estructural, catálogo cerrado por herramienta (MCP propio incluido), contención canónica de escrituras. Perfiles multiproveedor funcionales (profiles.json editable solo por el usuario). Trece skills originales preservadas como catálogo con inventario SHA-256. No hay instalación global, acceso a SQLite activa ni llamadas reales a modelos; ejecuciones reales (OpenCode y auditoría) bloqueadas pendientes de autorización de presupuesto. Certificación en sesiones reales vía claude --plugin-dir (sin instalar nada): evidencia en docs/claude-native-factory/.
## Build
Desde raíz: python3 native/build.py (dependencias del lockfile instaladas localmente, esbuild 0.28.2; el builder empaqueta además los validadores oficiales de security-audit). El artefacto native/dist/factory es descartable y el builder no sobrescribe uno existente; native/dist/.claude-plugin/marketplace.json (estructura oficial, validada con --strict) habilita instalación reversible iniciada por el usuario.
python3 native/test_pilot.py
claude plugin validate native/dist/factory --strict
## Frontera
No usar este piloto para modificar proyectos reales. Los hooks del Auditor clasifican toda herramienta (fail-closed ante lo no clasificado) y exigen aprobación humana (ask) para escrituras, shell y persistencia; la ejecución contra proveedores reales (delegación OpenCode y auditoría) permanece bloqueada hasta autorización expresa de presupuesto y paridad certificada. Para pruebas de consulta usar proyecto temporal y sesión aislada con --plugin-dir.
## Próximo incremento
1. Remediación y revalidación del flujo de auditoría (security-audit-focused-*) y perfiles standard/deep del orquestador nativo.
2. Paridad completa del Auditor: grants persistentes del registro, perfiles por ejecución, sandbox bwrap y recibos PostToolUse.
3. Handoffs con descriptores de orchestration.ts, herramienta de integridad SQLite y agregación de uso.
4. Ejecución real contra motores: solo con autorización expresa de presupuesto y controles certificados.
5. Certificar instalación/desinstalación del marketplace local en entorno aislado autorizado.
6. Después de la paridad certificada, retirada controlada de la UI como requisito (no borrar código histórico).

## Decisiones y estado de verificación (2026-12-11)
- La rama nativa parte de un candidato adaptativo, no de una versión certificada en producción; nada se hereda por certificado.
- Las definiciones originales de agentes siguen intactas en .opencode/agents; las nativas son consultivas y declaran su frontera.
- Los MCP se exponen sin credenciales y sin dependencia de una UI; planner, ledger, delegate y audit reutilizan código real del backend (planTask, assessAuditorTool, database.ts, opencode-permissions, runSecurityAuditOrchestrator), no reimplementaciones.
- Ledger/delegate/audit exigen FACTORY_STATE_DIR canónico aislado y se niegan (fail-closed) contra el estado activo de la fábrica; todo lo persistido pasa por redacción; la procedencia distingue declared (modelo), runtime (servidor) y observed/simulated.
- 13 grupos de pruebas Python OK (inventario, planner+intención, filesystem, auditor de hooks con 20 denegaciones y asks estructurales, ledger fail-closed y flujo, autoridad de proyecto y aislamiento canónico, run ledger, delegate con E2E simulada contra proceso controlado, perfiles, auditoría completa en simulación). Validación estricta PASS con 7 agentes, 16 skills y 5 servidores.
- Regresión legada real: npm ci + npm run verify exit 0 en este worktree (checkpoint d25c93e), con registro real de los 7 agentes en OpenCode 2.1.4.
- El builder compila reproducible con el esbuild local del lockfile; los validadores oficiales de security-audit viajan verificados dentro del artefacto.
- Interrupción por cuota del proveedor (429) durante la verificación final del incremento 0.13: cambios recuperados sin pérdida y comprometidos tras re-verificación completa.
