---
description: Uso observado e integridad de una tarea persistida (rondas, delegaciones ejecutadas, uso de procesos controlados).
argument-hint: "[threadId]"
allowed-tools:
  - mcp__plugin_factory_ledger__get_usage
  - mcp__plugin_factory_ledger__verify_integrity
  - mcp__plugin_factory_ledger__list_threads
---

# Uso e integridad de la fábrica

Con el `threadId` dado ($ARGUMENTS) — o el más reciente según `list_threads` si el usuario no lo indica — llama a `get_usage` y a `verify_integrity` del ledger y reporta:

1. **Rondas y delegaciones ejecutadas** con su estado.
2. **Uso observado** (input/output de procesos controlados): procedencia runtime; distingue explícitamente lo observado de lo declarado.
3. **Integridad SQLite** (`quick_check` y violaciones de claves foráneas) de la BD aislada.

No inventes cifras: si no hay delegaciones ejecutadas, el uso observado es cero y así se reporta. Los presupuestos de proveedor y de auditoría integral pertenecen a la Fase 9 y no se simulan.
