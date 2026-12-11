# 11 · Informe final para auditoría independiente — Adaptive Agent Harness

Fecha: 2026-12-11 · Estado de entrega: **CANDIDATO CON OBSERVACIONES —
VALIDACIONES PENDIENTES** (ver criterios al final).

## Referencias de trabajo

- Commit base: `a78f5ad` (rama `master`, sin modificaciones rastreadas;
  confirmado idéntico al de la auditoría anterior).
- Rama de trabajo: `feature/adaptive-agent-harness` (creada desde `a78f5ad`).
- Worktree aislado: `../opencode-software-factory-adaptive` (hermano del repo).
- Directorio de trabajo original: SIN CAMBIOS (elementos no rastreados
  conservados intactos).
- Instalación activa (`~/.local/share/opencode-software-factory`): **NO
  MODIFICADA** — sin despliegue, sin reinicio de servicio, sin migraciones.

## Archivos modificados (sobre `a78f5ad`)

| Archivo | Cambio | Motivo |
| --- | --- | --- |
| `control-center/src/api/adaptive-harness.ts` | NUEVO (192 líneas) | Perfil validado fail-closed, niveles 1-4, plan de olas, contrato de escalamiento |
| `control-center/src/api/adaptive-harness.test.ts` | NUEVO (308 líneas) | 20 pruebas: flag, niveles, olas, escalamiento, vistas, dedup |
| `control-center/scripts/adaptive-benchmark.mts` | NUEVO (180 líneas) | Comparativa reproducible (estimación declarada) |
| `control-center/src/api/execution.ts` | +176/−19 aprox | Dedup de rol, alcance por rol, handoffs selectivos, roster adaptativo, escalamiento, `USAGE-TOTAL`, opción + persistencia del flag |
| `control-center/src/api/orchestration.ts` | +124 | `renderSelectiveHandoffBlock` y `requiresFullTeamInstructions` compartido |
| `control-center/src/api/database.ts` | +13 | Campos aditivos `adaptiveHarness`/`adaptiveTier` en el snapshot (sin migración) |
| `control-center/src/api/server.ts` | +16/−4 | Parámetro booleano validado en las rutas start/continue |
| `docs/adaptive-agent-harness/00…10` | NUEVOS | Documentación completa de las fases |

## Confirmaciones verificables exigidas por la instrucción

1. **No se modificaron modelos, proveedores ni favoritos**: `opencode.json`,
   frontmatter de los 7 agentes y `verify-factory.sh` (registro real de agentes
   con modelos por rol) en verde — 19 PASS.
2. **La instalación activa no fue modificada**: ningún `npm run deploy`, ningún
   `systemctl`, ninguna escritura fuera del worktree.
3. **Los 7 agentes permanecen**; el registro de OpenCode los cargó en la
   verificación final.
4. **El Auditor no perdió capacidades**: cero cambios en `auditor-*`;
   pruebas de contrato en verde.
5. **Permisos no ampliados**: cero cambios en `permission-approvals`,
   `opencode-permissions`, `filesystem-guards`, `claude-mcp`.

## Resultados reales de pruebas (evidencia en esta sesión)

- `npm run verify` completo tras TODOS los cambios: **exit 0** (suite de
  orquestación completa, typecheck API+web, security:audit, py_compile,
  verify-factory.sh con 19 PASS + 25 pruebas Python OK + 7 agentes + self-test,
  `git diff --check`).
- Pruebas nuevas: 20/20.
- Regresión encontrada y corregida: contrato estructural del bucle de olas
  (detalle y causa raíz en `08-regression-certification.md`).

## Hallazgos originales corregidos

- H1 duplicación de rol en ambas rutas → fuente única (engine system prompt).
- H2 bloque operativo universal → alcance por rol (política universal intacta).
- H3 amplificación por handoffs íntegros → vistas selectivas deterministas
  (Árbitro conserva íntegros; orígenes en ledger).
- H4 roster sobre-prescriptivo → niveles 1-4 deterministas (equipo completo
  explícito JAMÁS reducido; selección manual intacta).
- H5 verificaciones redundantes → contrato de reutilización + prioridad de
  evidencia (recibos shell existentes como ledger determinista).
- H6 telemetría dispersa → agregado `USAGE-TOTAL` aditivo (null explícito).

## Resultados de optimización (estimaciones DECLARADAS; tokens reales pendientes)

Ver `09-benchmark-results.md`: −71 % chars de prompt en escenarios de
optimización, −29 % invocaciones, escenario E (alto riesgo) −47 % con equipo
completo, escenario J = fidelidad a la selección explícita (no optimización).

## Pendientes y limitaciones (honestidad de la entrega)

1. **Certificación end-to-end contra proveedores reales**: PENDIENTE de
   autorización expresa de presupuesto (no se consumió cuota alguna).
2. **Comparativa de tokens/duración reales**: pendiente de lo anterior; los
   eventos `USAGE`/`USAGE-TOTAL` ya lo capturarán sin cambios adicionales.
3. **Escalamiento** (`SOLICITAR_ESPECIALISTA`): V1 registro + decisión humana;
   no incorpora automáticamente al especialista (conservador por diseño).
4. **UI**: no se añadió control visual (activación por API/entorno); el diseño
   actual no se tocó.
5. El artículo de referencia evalúa modelos Claude de última generación;
   las hipótesis sobre modelos flash (Kimi/GLM/DeepSeek) requieren la
   certificación E2E — el diseño lo asume aplicando solo optimizaciones
   semánticamente seguras (dedup literal y procedimientos inalcanzables).

## Riesgos residuales

- Calidad de extractos en informes no canónicos (mitigado: extracto etiquetado
  + fidelidad-first bajo presupuesto + orígenes siempre en ledger).
- Modelos flash ante prompts más compactos: por verificar en E2E; reversión
  por ronda disponible.
- Ningún riesgo de seguridad identificado: los mecanismos de protección no se
  tocaron (ver confirmaciones 1-5).

## Reproducción de la certificación

```bash
git worktree add ../opencode-software-factory-adaptive feature/adaptive-agent-harness
cd ../opencode-software-factory-adaptive/control-center
npm ci
npm run verify                      # exit 0 esperado
npx tsx --test src/api/adaptive-harness.test.ts   # 20/20
npx tsx scripts/adaptive-benchmark.mts           # estimación −71 % (sin J)
```

## Estado de la entrega

**CANDIDATO CON OBSERVACIONES — VALIDACIONES PENDIENTES.**

Cumple: funcionalidades conservadas, siete agentes, selección manual,
interoperabilidad, modo directo y auditoría sin cambios, Auditor intacto,
permisos sin ampliar, trazabilidad e integridad intactas, pruebas reales en
verde, mecanismo de reversión, instalación activa intacta.

Observaciones: certificación E2E con proveedores reales pendiente de
presupuesto autorizado; activación por defecto bloqueada hasta esa
certificación y la auditoría independiente. **No se autocertifica como
aprobado para producción.**
