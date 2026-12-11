# 08 · Pruebas de regresión y certificación — Fase 8

## Comandos de verificación reales (ejecutados, con evidencia)

Todos ejecutados en el worktree aislado `opencode-software-factory-adaptive`,
rama `feature/adaptive-agent-harness`, SIN consumir cuota de proveedores y sin
tocar la instalación activa.

| Comando | Resultado | Evidencia |
| --- | --- | --- |
| `npm ci` | exit 0 | instalación limpia en worktree |
| `npm run test:orchestration` (línea base, sin cambios) | exit 0 | suite completa en verde |
| `npm run test:orchestration` (con cambios) | exit 0 | suite completa en verde |
| `npm run typecheck` (API + web) | exit 0 | sin errores tras cada bloque |
| `npm run security:audit` | exit 0 (incluido en verify) | parte de `npm run verify` |
| `npm run verify` COMPLETO (con cambios, sin pipe) | **exit 0** | test:orchestration + typecheck + security:audit + py_compile + verify-factory.sh (19 líneas PASS, 25 pruebas Python OK, 7 agentes registrados por OpenCode 2.1.4, self-test OK) + `git diff --check` |
| `npx tsx --test src/api/adaptive-harness.test.ts` | 20/20 pass | pruebas nuevas |

## Regresión encontrada y corregida (causa raíz)

- **Síntoma**: `security-audit-execution-integration.test.ts` exigía que el
  bucle de olas tradicional quedara inmediatamente tras `} else {`
  (contrato estructural: "el flujo tradicional sigue usando exactamente las
  olas oficiales"). Mi primera versión interpuso el registro del plan de olas
  adaptativo entre `else` y el bucle → aserción roja.
- **Causa raíz**: ubicación del bloque de registro, no semántica.
- **Corrección**: el registro adaptativo se mueve ANTES de la rama
  `if (securityAudit)`; el contrato estructural queda intacto y la prueba
  certificada NO se modificó.
- **Lección registrada**: el primer `npm run verify` en segundo plano usó
  `| tail`, lo que enmascaró el fallo (exit del tail). Se re-ejecutó sin pipe;
  todas las verificaciones posteriores usan el exit code real.

## Cobertura de los escenarios de la instrucción (Fase 8, A-V)

| Escenario | Cobertura real |
| --- | --- |
| A consulta sencilla | Prueba nivel 1 + benchmark A |
| B cambio visual | Prueba nivel 2 + benchmark B |
| C corrección funcional | Prueba nivel 2/3 + benchmark C |
| D módulo intermedio | Prueba nivel 3 + benchmark D |
| E alto riesgo | Prueba nivel 4 (equipo completo) + benchmark E |
| F ingeniería inversa | Prueba activación condicional reverse + benchmark F |
| G auditoría seguridad/remediación | SIN CAMBIOS de flujo (perfil → null); suite security-audit completa en verde (950+ líneas de pruebas existentes) |
| H modo directo | SIN CAMBIOS (rama directMode de makeAgentPrompt intacta; perfil descartado); direct-mode.test.ts en verde |
| I flujo tradicional completo | Flag apagado = comportamiento byte a byte; prueba `traditional prompt keeps the certified behaviour` + suite existente |
| J selección manual / equipo completo | `requiresFullTeamInstructions` jamás reduce; benchmark J |
| K interoperabilidad Claude/OpenCode | Dedup aplica a ambas rutas (Claude systemPrompt.append; OpenCode agente nativo); suite de contratos multi-motor en verde |
| L cancelación/recuperación | SIN CAMBIOS de mecanismo (cancelExecution intacto) |
| M agente fallido / handoff ausente | Prueba "SIN HANDOFF VÁLIDO" sin fabricación |
| N presupuesto agotado | Mecanismos existentes intactos (07) |
| O acceso fuera del proyecto | Guards intactos (filesystem-guards en suite, sin cambios) |
| P perfil solo lectura | Sin cambios de perfiles; pruebas de contrato Python en verde |
| Q reutilización incorrecta | Contrato de reutilización con vigencia comprobable (04) |
| R instrucciones maliciosas en handoffs | Prueba dedicada: texto inerte, sin elevación |
| S compatibilidad registros históricos | Campos aditivos; snapshot histórico legible (typecheck + pruebas database) |
| T concurrencia/dependencias/ciclos | Orden fijo de olas + prueba deriveWavePlan |
| U aprobaciones humanas | createClaudeDecision/permission-approvals intactos |
| V integridad de artefactos | prepareHandoffOutput/collectTechnicalDeliverables intactos + integridad propagada en vistas selectivas |

## Certificación end-to-end contra proveedores reales

**PENDIENTE de autorización expresa de presupuesto.** Todo lo anterior son
pruebas automatizadas reales (sin motores) + estimaciones deterministas
declaradas. La activación por defecto queda bloqueada hasta esa certificación
y la auditoría independiente. No se afirma ninguna certificación end-to-end.
