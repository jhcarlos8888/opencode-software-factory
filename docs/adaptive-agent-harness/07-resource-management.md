# 07 · Presupuestos, tiempo y telemetría — Fase 6

## Mecanismos existentes (reutilizados, sin subsistemas paralelos)

- **Uso por agente**: eventos `USAGE` ya existentes — OpenCode (session_v2:
  tokens input/output/reasoning/cache) y Claude (SDK result: input/output/
  cache read/write). Sin cambios.
- **Presupuesto de auditoría**: `security-audit-budget.ts` (invocaciones,
  concurrencia, duración) con aborto real y reconciliación — sin cambios.
- **Espera humana**: `human-wait-deadline.ts` + estados `waiting` — sin cambios.
- **Cancelación/recuperación**: `cancelExecution`,
  `markUnfinishedExecutionsInterrupted` — sin cambios.

## Cambio aplicado: agregado por ejecución (`USAGE-TOTAL`)

Al cerrar cada ejecución (antes del estado terminal) se emite un evento
`USAGE-TOTAL` que agrega los eventos `USAGE`:

```json
{
  "source": "aggregate-execution-events",
  "invocationReports": N,
  "tokens": { "input": …, "output": …, "cacheRead": …, "cacheWrite": …, "reasoning": … },
  "incompleteProviderData": false,
  "perAgentDurationMs": [{ "agentId": "tester", "ms": 123456 }]
}
```

Reglas de fidelidad (requisito de la instrucción):
- Solo se suman valores que el proveedor informó; **lo desconocido viaja como
  `null`** y `incompleteProviderData` lo señala — nunca se inventan tokens.
- Duración por agente desde startedAt/finishedAt reales; la espera humana ya
  está diferenciada por los estados `waiting` del ledger (no se mezcla).
- Aditivo: campo de evento nuevo, sin migración de SQLite, consultable en el
  historial de ejecuciones como cualquier evento.

## Límites reales informados al agente

El prompt adaptativo declara el contrato de escalamiento (decisión humana, sin
consumo automático) y la vista selectiva declara sus presupuestos y el hecho
de que los orígenes completos viven en el ledger — el agente sabe qué evidencia
tiene y qué le falta. No se imponen presupuestos arbitrariamente pequeños ni
instrucciones exageradas de esfuerzo; los presupuestos duros siguen siendo los
certificados de security-audit y la cancelación humana.

## Agotamiento de presupuesto

Comportamiento preexistente conservado: progreso persistido, estado
`interrupted`/`failed` explícito, nada se certifica como completo sin estarlo,
sin consumo adicional de pago ni cambio silencioso de modelo. El evento
`USAGE-TOTAL` se emite también en cierres con fallo (vía snapshot final).
