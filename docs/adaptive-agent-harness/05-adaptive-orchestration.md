# 05 · Orquestación adaptativa — Fase 4

## Hallazgo corregido (H4)

`planTask` recomendaba 5 agentes para casi cualquier implementación y 6 para las
amplias; la ejecución recorría las 6 olas fijas `EXECUTION_WAVES` aunque la
tarea fuera pequeña.

## Diseño

- **Niveles 1-4 deterministas** (`adaptiveRosterFromPlan`): deciden el equipo a
  partir de las señales que el planificador certificado ya extrajo de la
  instrucción real — SIN ninguna llamada adicional a LLM. Ver tabla en
  `01-architecture-and-design.md`.
- **Los 7 especialistas se conservan**: el roster adaptativo solo reduce
  participantes por tarea; las asignaciones del equipo, los modos, los modelos
  y el registro de los 7 en el ledger quedan intactos (los no convocados
  figuran `skipped` con motivo, como antes).
- **Selección manual respetada**: las asignaciones habilitadas/deshabilitadas
  del usuario se aplican igual (`selectAgentsForTask`); si el plan adaptativo
  necesita un agente deshabilitado, la admisión falla con el mismo mensaje
  accionable de siempre (la fábrica nunca reactiva asignaciones sola).
- **Equipo completo explícito** (`requiresFullTeamInstructions`, fuente única
  compartida con el resumen de ejecución): jamás se reduce. El benchmark
  demuestra que el modo tradicional IGNORABA esa petición (recomendaba 1
  agente) y el adaptativo la RESPETA (7).

## Dependencias, paralelización y prevención de ciclos

- La ejecución sigue iterando `EXECUTION_WAVES` (contrato estructural del test
  de integración INTACTO): orden canónico descubrimiento → reconstrucción →
  propuesta → pruebas → revisión → arbitraje. El orden fijo imposibilita
  ciclos y delegaciones infinitas.
- La concurrencia entre motores (paralela) y la serialización por motor
  quedan EXACTAMENTE como estaban: `runWave` no cambió.
- `deriveWavePlan(selected)` expone el plan efectivo para registro/auditoría y
  pruebas; olas sin agentes seleccionados son no-ops, así que menos roster =
  menos invocaciones reales.
- **Escalamiento controlado**: contrato `SOLICITAR_ESPECIALISTA: <agente> —
  <motivo>` (máx. 4 por informe, agente ∈ los 7 reales). El orquestador SOLO
  REGISTRA la solicitud en el ledger (evento ORCHESTRATOR warning); la
  incorporación queda a decisión humana en la siguiente instrucción del
  proceso. NUNCA activa agentes, concede permisos ni consume presupuesto
  automáticamente. Los agentes no adquieren capacidad de crear subagentes
  (denegación de `Agent`/`Task` sin cambios).

## Finalización anticipada

No se implementa terminación anticipada arbitraria: con roster reducido, las
olas no aplicables no existen y la ejecución termina al agotar las olas
necesarias — equivalente determinista y auditable.

## Pruebas

`adaptive-harness.test.ts`: niveles 1-4, equipo completo explícito, activación
condicional de reverse, orden/ciclos del plan de olas, contrato de
escalamiento acotado y validado contra el roster real.
