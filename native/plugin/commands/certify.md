---
description: Evaluación de certificación con evidencia real; rechaza explícitamente lo que no cumple los criterios.
argument-hint: "[runId de ronda o runId de auditoría]"
allowed-tools:
  - mcp__plugin_factory_ledger__get_run
  - mcp__plugin_factory_ledger__get_task
  - mcp__plugin_factory_ledger__verify_integrity
  - mcp__plugin_factory_audit__audit_get_run
  - mcp__plugin_factory_audit__audit_status
  - mcp__plugin_factory_filesystem__*
---

# Certificación de la fábrica (evaluación, no autocertificación)

Evalúa si un trabajo **cumple los criterios de certificación** usando exclusivamente evidencia persistida. Una certificación jamás se deriva de declaraciones del modelo.

## Criterios (todos obligatorios; el fallo de uno bloquea)

1. **Auditoría de seguridad** (`audit_get_run`): certificable SOLO si `executionMode` es `real` Y `status` es `complete` con ambos validadores `pass`. Si `executionMode` es `simulation`, la conclusión es obligatoria: **BLOQUEADO — SIMULACIÓN**: una simulación demuestra la integración del orquestador, no propiedades del software analizado; nunca la presentes como auditoría real. Los runs `sim-*` no son reetiquetables.
2. **Cambios de código**: la ronda (`get_run`) debe mostrar agentes en estado terminal, con evidencia de verificación **runtime-observada** (eventos `delegation-executed`/`usage-tokens`/`handoff-observed` o recibos) — los informes `declared` solos NO acreditan verificación.
3. **Integridad**: `verify_integrity` debe devolver `quickCheck:"ok"` y cero violaciones de claves foráneas.
4. **Revisiones**: si hubo cambios, debe existir revisión independiente con estado final APROBADO/APROBADO CON OBSERVACIONES — si falta o quedó BLOQUEADO, la certificación queda BLOQUEADA.

## Salida obligatoria

- **CERTIFICABLE** (excepcional): lista la evidencia exacta (IDs de run, hashes, eventos) que sustenta cada criterio.
- **BLOQUEADO** (esperado hoy): lista exactamente qué evidencia falta y qué autorización la desbloquearía (presupuesto para ejecución real).
- Nunca inventes estados, ni cites evidencia que no esté en el ledger, ni suavices un BLOQUEADO.
