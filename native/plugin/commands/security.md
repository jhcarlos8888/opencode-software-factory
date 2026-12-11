---
description: Clasifica deterministamente una solicitud de seguridad y enruta orientación, revisión focalizada o auditoría integral.
argument-hint: "[solicitud de seguridad]"
allowed-tools:
  - mcp__plugin_factory_planner__detect_audit_intent
  - mcp__plugin_factory_filesystem__*
  - mcp__plugin_factory_ledger__*
---

# Seguridad de la fábrica

Primero llama a `detect_audit_intent` del MCP planner con la solicitud original ($ARGUMENTS). Nunca decidas la clase tú mismo: la clasificación es determinista.

- **guidance sin clarificación**: orientación consultiva. Usa el catálogo `security-audit` (skill de referencia del plugin) y el MCP filesystem para leer el código pertinente; entrega riesgos con evidencia y rutas concretas. No simules escaneos ejecutados.
- **guidance con requiresClarification**: haz UNA sola pregunta al usuario y repite la clasificación con su respuesta.
- **remediation**: revisión focalizada del área señalada vía el especialista Reviewer; los cambios propuestos son propuestas no aplicadas. La remediación verificada (revalidación con evidencia) sigue pendiente en el piloto.
- **full_audit**: informa sin rodeos que la auditoría integral (olas de hunters, cobertura, validadores, presupuestos) sigue pendiente de integración nativa (Fase 9) y NO la sustituyas por una revisión superficial presentándola como equivalente. Ofrece como alternativa la orientación consultiva y registra la limitación.

Registra la solicitud y el resultado en el ledger (`create_task` + `record_evidence`) con procedencia declarada. Ningún resultado de este comando es certificación.
