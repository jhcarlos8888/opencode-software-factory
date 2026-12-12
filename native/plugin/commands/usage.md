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

No inventes cifras: si no hay delegaciones ejecutadas, el uso observado es cero y así se reporta. El consumo autoritativo de proveedores vive en las reservas del gateway (consulta `/factory:quota` o `models.py quota-view`/`decisions-view` en terminal); este comando reporta el uso del ledger, no lo sustituye. En las reservas del gateway, los tokens de caché estilo Anthropic son adicionales a `input_tokens` y cuentan en el presupuesto acumulado; una reserva `settled_unknown` invalida cualquier cifra de éxito de esa ejecución.
