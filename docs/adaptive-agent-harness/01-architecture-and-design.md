# 01 · Arquitectura y diseño — Adaptive Agent Harness

Rama: `feature/adaptive-agent-harness` · Base: `a78f5ad` · Worktree:
`opencode-software-factory-adaptive`. La instalación activa NO se modifica.

## Principio rector

Cada optimización vive tras un **perfil de feature flag validado y
deshabilitado por defecto** (`adaptive-harness.ts` → `resolveAdaptiveHarness`).
Con el flag apagado, todos los mecanismos certificadas producen resultados
idénticos a los de `master` (prompts byte a byte, handoffs íntegros, roster del
planificador tradicional). No se eliminó ninguna funcionalidad, agente, permiso,
garantía ni flujo.

## Componentes nuevos

| Componente | Archivo | Responsabilidad |
| --- | --- | --- |
| Perfil + niveles + olas + escalamiento | `control-center/src/api/adaptive-harness.ts` (nuevo) | Resolución fail-closed del flag (`StartExecutionOptions.adaptiveHarness` booleano estricto o `FACTORY_ADAPTIVE_HARNESS=1`), roster determinista por niveles 1-4, plan de olas por dependencias, contrato `SOLICITAR_ESPECIALISTA` |
| Vista selectiva de handoffs | `orchestration.ts` → `renderSelectiveHandoffBlock` | Extracto determinista sin LLM, con integridad del original y hash en espacio de nombres distinto |
| Deduplicación y alcance por rol | `execution.ts` → `makeAgentPrompt(…, adaptive)` | Fuente única de rol (system prompt del motor) y procedimientos operativos solo para roles ejecutores |
| Telemetría agregada | `execution.ts` → evento `USAGE-TOTAL` | Suma aditiva de los eventos USAGE por agente ya existentes, con `null` explícito para lo no informado |
| Benchmark reproducible | `control-center/scripts/adaptive-benchmark.mts` | Comparación determinista tradicional vs adaptativo (estimación declarada) |
| Pruebas | `control-center/src/api/adaptive-harness.test.ts` | 20 pruebas de flag, niveles, olas, escalamiento, vistas selectivas y prompts |

## Flujo de decisión del perfil

```
HTTP body { adaptiveHarness?: boolean }      (server.ts: validación estricta)
        │
        ▼
StartExecutionOptions.adaptiveHarness        (execution.ts)
        │  resolveAdaptiveHarness(options, process.env)
        ▼  → booleano estricto; env solo activa (1|true), nunca desactiva un false explícito
AdaptiveHarnessProfile { enabled, promptDedup, selectiveHandoffs, adaptiveRoster }
        │
        ├─ directMode o security-audit → perfil descartado (null): flujos
        │   certificados intactos; se registra el motivo en el ledger.
        │
        ▼  adaptiveActive
configurationSnapshot.adaptiveHarness (+ adaptiveTier)   → persistencia aditiva
        │
        ▼
executeRun(workflow.adaptive) → makeAgentPrompt + registro de olas + escalamiento
```

## Niveles del roster (deterministas, sin llamadas nuevas a LLM)

| Nivel | Señales del planificador existente | Equipo |
| --- | --- | --- |
| 1 | `explanation`/`general` | `architect` |
| 2 | `implementation` acotado (complejidad media, sin señales de riesgo ni alcance modular) | `implementer`, `tester` |
| 3 | alcance modular (módulo/servicio/endpoint/persistencia) o señales security de guía | + `architect` (+ `reviewer` si hay riesgo) |
| 4 | complejidad alta / alcance amplio / auditoría / petición explícita de equipo completo | equipo tradicional completo (7 con petición explícita) |

Diagnóstico y arquitectura revisión conservan sus equipos tradicionales de solo
lectura. `reverse` se activa condicionalmente como antes. La selección manual
del usuario (asignaciones habilitadas/deshabilitadas y equipo guardado) se
respeta sin cambios mediante `selectAgentsForTask`; una petición explícita de
equipo completo (`requiresFullTeamInstructions`, fuente única compartida con el
resumen de ejecución) jamás se reduce.

## Invariantes conservados (verificados por pruebas y auditoría de contratos)

- Los 7 especialistas permanecen; nadie se elimina.
- La ejecución itera `EXECUTION_WAVES` (contrato estructural
  `security-audit-execution-integration.test.ts` intacto); la concurrencia
  entre motores y la serialización por motor no cambian.
- Modo directo, security-audit y remediación: sin cambios (perfil → null).
- Auditor determinista, permisos, aprobaciones, SHA-256, `idAuthor`,
  truncado 48 000 con marcador, ledger SQLite: sin cambios.
- Modelos, proveedores, favoritos, `opencode.json`: sin cambios.
