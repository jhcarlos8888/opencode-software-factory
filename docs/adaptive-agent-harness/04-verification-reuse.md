# 04 · Reutilización inteligente de verificaciones — Fase 3

## Análisis de responsabilidades (sin cambios de código de permisos)

| Rol | Responsabilidad conservada |
| --- | --- |
| Implementer | Comprobaciones pertinentes durante el desarrollo (sin cambios) |
| Tester | Proporcionar evidencia real: comando exacto, código de salida, pruebas no ejecutadas (sin cambios) |
| Revisor | Revisión independiente del diff, contratos, riesgos, suficiencia de pruebas (sin cambios) |
| Árbitro | Resolver discrepancias consolidando registros, no repitiendo trabajo (sin cambios) |

## Activos deterministas ya existentes (aprovechados, no duplicados)

1. **Recibos shell persistidos** (`getExecutionShellToolEvents` →
   `formatShellExecutionAuditContext`): command, workdir, exitCode y hora por
   llamada, entregados ya a Revisor y Árbitro como "FUENTE DE VERDAD SQLITE".
   Este ES el ledger determinista de verificaciones: no se construyó ningún
   subsistema paralelo.
2. **Estado real del código**: los recibos llevan workdir y hora; el diff y el
   commit HEAD los aporta el propio proyecto. No se usa el commit HEAD como
   único identificador del estado (los handoffs citan archivos afectados y los
   recibos citan workdir/hora reales).

## Cambios aplicados (solo con el flag activo)

1. **Prioridad de evidencia en la vista selectiva**: la sección
   VERIFICACIONES EJECUTADAS recibe el presupuesto mayor (2 400 de 6 000
   chars) — la evidencia real de Tester (comando + código de salida) llega
   completa a Revisor y Árbitro sin necesidad de re-ejecutarla.
2. **Contrato de reutilización en el prompt** (instrucciones adaptativas):
   - Tester: re-ejecuta solo si cambió el código/dependencias, si la evidencia
     es insuficiente o si reproducir el defecto lo exige; cita la evidencia
     reutilizada y nunca presenta una verificación ajena como propia.
   - Revisor: no exige re-ejecutar pruebas con evidencia auténtica vigente;
     señala expresamente evidencia insuficiente, desactualizada o ausente.

## Lo que NO se hizo (protección de garantías)

- Ningún mecanismo que OMITA pruebas requeridas: la evidencia debe existir; la
  reutilización exige vigencia comprobable.
- No se añadió un modelo dedicado a resumir evidencias (coste > ahorro).
- El flujo tradicional conserva sus instrucciones exactas.
