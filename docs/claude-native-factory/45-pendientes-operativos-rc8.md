# 45 — Pendientes operativos RC8

> Estado honesto al cierre de esta serie (docs 39-44): lo implementado es
> determinista, opt-in y verificado con suites locales; lo que NO se hizo se
> lista aquí sin disfrazarlo de completado.

## 1. Lo que NO se ejecutó en este paso

- **Sin inferencia real de proveedores ni benchmark de producción**: no se
  ejecutó ninguna ronda con proveedores reales para medir antes/después; no
  se midieron tokens, caché ni latencia reales; no se consumió cuota ni se
  requirieron autorizaciones nuevas. La validación de las evidencias
  persistentes fue de SOLO LECTURA (doc 39) y los benchmarks son sintéticos.
- **Sin commits ni push**: esta serie de documentos y los cambios asociados
  no fueron confirmados ni publicados por este paso.
- **Revisión independiente realizada**: hubo primera pasada y seguimiento
  sobre los fixes; los defectos demostrables se corrigieron antes del cierre
  (ver docs 41 y 44). El trabajo queda sin sincronizar ni publicar y sin
  commits.
- **Sincronización y publicación del artefacto nativo/plugin NO
  ejecutadas**: la reconstrucción oficial SÍ se ejecutó
  (`FACTORY_BACKUPS_DIR=/tmp/opencode/pre-update-backups bash
  scripts/factory-claude.sh update` → exit 0, respaldo de la reconstrucción
  final en `pre-update-20261216211024/factory-dist`, `claude plugin validate
  native/dist/factory --strict` → PASS con 2 avisos cosméticos
  preexistentes), pero el artefacto no se sincronizó ni publicó.

## 2. Límites funcionales vigentes (honestos, no ocultos)

- **Ya implementado (cableado nativo opt-in, `FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1`,
  por defecto desactivado y byte-idéntico en los campos y eventos de
  optimización; la instrumentación `toolTelemetry` de `get_usage` es P0
  preexistente y no depende del flag)**: contexto selectivo sobre el
  catálogo multi-raíz de 16 skills con dedupe exacto y límite de bloque
  (doc 41); presupuestos adaptativos consultivos en `plan_task` y vistas
  selectivas de handoffs nivel 4 en `get_run` (doc 42); disponibilidad
  consultiva/veto objetivo con colector FAMR readOnly (veto SOLO con
  `cooldown`/`exhausted` explícitos del proveedor requerido; `unknown` no
  bloquea ni conmuta; sin segundo router) y concurrencia consultiva por olas
  (doc 43); ciclos advisory (doc 40).
- **Detección de ciclos solo advisory**: `detectUnproductiveToolCycles`
  (doc 40) es análisis no bloqueante; no interrumpe ni cancela fases y no
  produce cortes automáticos de presupuesto a partir de señales de ciclo.
- **CLI Python**: `scripts/selective-context.py` sigue indexando
  solo las 12 skills de `.opencode/skills` (doc 41); la indexación de 16
  skills es de la variante TS.
- **Benchmark sintético, no real**: las cifras de 168000 → 148800
  caracteres (−11%, doc 42) y las del benchmark nativo (el prompt CRECE en
  modo `selected` porque adjunta evidencia íntegra; delta 0 en fallback y
  dedupe, doc 44) son sobre fixtures sintéticos: NO son tokens ni ahorros de
  producción.
- **Disponibilidad sin reacción automática**: la evaluación de disponibilidad
  no introduce espera ni un segundo router; excluye candidatos explícitamente
  vetados y respeta las alternativas admitidas por FAMR. Solo bloquea si
  no existe alternativa legítima no vetada (doc 43). Sin inferencia real: los estados se leen de la
  BD FAMR, no de llamadas en vivo.

## 3. Sin inferencia externa primero, con autorización después

El orden acordado se mantiene: fixtures y suites locales primero; un
benchmark acotado con proveedores reales (tareas equivalentes y
reproducibles, antes/después con evidencia) solo cuando haya autorización y
cuota disponibles. Ningún ahorro se declara sobre datos que no existan.

## 4. Higiene del repositorio

- Los artefactos personales `.playwright-mcp/` y los PNG generados NO
  están relacionados con esta serie y NO deben confirmarse al repositorio.
- Verificación de whitespace de esta serie:

```bash
git diff --check
# Registrado tras la reescritura de los docs 39-45: exit 0.
```

Nota: al ser archivos nuevos sin seguimiento, `git diff --check` los cubre
una vez añadidos al índice; la verificación puntual de espacios finales de
los 7 archivos se registró en el informe del paso correspondiente.

## 5. Restricciones operativas que se mantienen

- Sin desactivar sandbox, auditor, reconciliación ni controles de identidad.
- Sin elevar límites globales de tokens en runtime (los presupuestos del
  doc 42 nunca superan las cápsulas base).
- Sin Use Balance ni modelos de pago habilitados.
- Sin modificar asignaciones canónicas de modelos ni la configuración
  global del operador.

## 6. Próximos pasos (no bloqueantes)

1. Revisión independiente adicional del diff final, si el operador la
   solicita (la primera pasada y el seguimiento de fixes ya se aplicaron;
   docs 41 y 44).
2. Integración final y, si procede, commit/push con aprobación del
   operador.
3. Ejecutar el benchmark con proveedor real cuando existan autorización y
   cuota, con tareas equivalentes y reproducibles (los benchmarks vigentes
   son sintéticos y no miden inferencia).
4. Sincronizar y verificar la integridad del artefacto nativo/plugin si se
   publican los cambios (reconstrucción oficial y validación strict ya
   ejecutadas; sincronización/publicación pendientes).
5. Si el operador lo autoriza, ampliar la reacción del runtime ante
   disponibilidad (p. ej. espera explícita ante cooldown con confirmación
   humana), siempre opt-in, fail-closed y sin conmutación automática.


## 7. Revisión posterior de cierre — 2026-12-17

Integridad de handoffs, procedencia, recuperación, transferencia por
referencias, aislamiento por proyecto y contingencias autorizadas
implementadas y verificadas (doc 44 §6). Se conserva el modo experimental
desactivado por defecto. No se requiere otra fase de optimización para
usar el flujo estable; queda pendiente la aceptación real con cuota y
autorización del operador. No se modifica la BD canónica, el perfil
económico, el proyecto empresarial ni la configuración global. La
publicación y sincronización del plugin instalado son acciones de
despliegue separadas.
