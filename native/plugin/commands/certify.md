---
description: Certificación determinista ejecutada por código; rechaza simulaciones y evidencia insuficiente.
argument-hint: "[runId de auditoría]"
allowed-tools:
  - mcp__plugin_factory_audit__evaluate_certification
  - mcp__plugin_factory_audit__audit_get_run
  - mcp__plugin_factory_ledger__get_run
  - mcp__plugin_factory_ledger__verify_integrity
  - mcp__plugin_factory_filesystem__*
---

# Certificación de la fábrica (evaluación por código, no por instrucciones)

La evaluación NO la haces tú siguiendo este texto: la ejecuta el certificador determinista. Llama a `evaluate_certification` del MCP audit con el runId ($ARGUMENTS) y transcribe su veredicto tal cual:

- **CERTIFICABLE**: todos los criterios deterministas (modalidad real, estado completo, validadores oficiales, finalización persistida, integridad SQLite) pasaron con evidencia persistida. Presenta los checks con sus detalles. La aprobación definitiva de producción sigue siendo humana y externa.
- **BLOQUEADO**: transcribe los criterios fallidos con su detalle y qué acción los desbloquearía. Una simulación (`sim-*`) es SIEMPRE BLOQUEADO por modalidad y jamás puede reetiquetarse.

No emitas ningún certificado por tu cuenta, ni suavices un BLOQUEADO, ni cites evidencia que no esté en la respuesta del certificador o en `audit_get_run`/`get_run`.
