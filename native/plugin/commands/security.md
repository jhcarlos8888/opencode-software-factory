---
description: Clasifica deterministamente una solicitud de seguridad y enruta orientación, revisión focalizada o auditoría integral.
argument-hint: "[solicitud de seguridad]"
allowed-tools:
  - mcp__plugin_factory_planner__detect_audit_intent
  - mcp__plugin_factory_filesystem__*
  - mcp__plugin_factory_ledger__*
  - mcp__plugin_factory_audit__*
---

# Seguridad de la fábrica

Primero llama a `detect_audit_intent` del MCP planner con la solicitud original ($ARGUMENTS). Nunca decidas la clase tú mismo: la clasificación es determinista.

- **guidance sin clarificación**: orientación consultiva. Usa el catálogo `security-audit` (skill de referencia del plugin) y el MCP filesystem para leer el código pertinente; entrega riesgos con evidencia y rutas concretas. No simules escaneos ejecutados.
- **guidance con requiresClarification**: haz UNA sola pregunta al usuario y repite la clasificación con su respuesta.
- **remediation**: revisión focalizada del área señalada vía el especialista Reviewer; los cambios propuestos son propuestas no aplicadas. La remediación/revalidación productiva (`audit_remediation_real`) existe con gates del operador, presupuestos y doble verificador, pero la certificación integral sigue pendiente: preséntala con esa cautela y nunca como equivalencia de una auditoría completa.
- **full_audit**: la auditoría integral existe en modo **simulación** (`audit_run_simulated` del MCP audit): ejecuta el orquestador real (reconocimiento, cobertura, hunters, críticos, verificación, consolidación, presupuestos, validadores oficiales) con un invoker determinista sobre un fixture temporal, sin motores ni gasto. Preséntala SIEMPRE como simulación y consulta `audit_status`/`audit_get_run` para el detalle. La **ruta real** (`audit_run_real`) requiere gates del operador (autorización, presupuesto, perfil, binario/gateway) y está deshabilitada por defecto: sin ellos, dilo sin rodeos y NO la sustituyas por una revisión superficial presentándola como equivalente. El motor Claude solo ejecuta vía gateway FAMR con identidad de ejecución o módulo de contrato explícito (fail-closed `claude_gateway_required` en otro caso). Un run real `incomplete` puede reanudarse con `audit_run_real` + `resumeRunId` (mismo perfil/proyecto; jamás un run completo): conserva runId, alcance y consumo histórico como semilla, con lock anti-duplicado —no reinicies desde cero ni presentes la simulación como auditoría real. `/factory:resume` sigue siendo la recuperación del ledger de trabajo, no de este comando. Ningún resultado es certificación productiva integral (pendiente, ver docs/claude-native-factory/13-…md).

Registra la solicitud y el resultado en el ledger (`create_task` + `record_evidence`) con procedencia declarada. Ningún resultado de este comando es certificación.
