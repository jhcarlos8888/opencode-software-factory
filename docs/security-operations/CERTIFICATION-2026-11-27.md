# Certificación de Security Operations — 27 de noviembre de 2026

Documento propio de este repositorio. Registra qué se verificó el 27 de
noviembre de 2026 sobre la modalidad `security-audit`, con qué evidencia y qué
queda fuera del alcance certificado. Handoff de origen: `IMPL-2026-11-27-05`.
Contexto de integración en [`INTEGRATION.md`](INTEGRATION.md); arquitectura en
[`ARCHITECTURE.md`](ARCHITECTURE.md). No se consignan hechos que no se hayan
medido en esta sesión; los pendientes se listan explícitamente.

## 1. Estado inicial verificado

| Elemento | Valor |
| --- | --- |
| Rama | `integration/security-operations` |
| HEAD | `ca3a615` |
| Árbol de trabajo | Limpio salvo `.playwright-mcp/` sin trazado |
| Remoto | `origin/integration/security-operations` sincronizado |
| `master` | `867892d` |
| Servicio | Activo; build previo `sha256:4737e4e8…` |
| SQLite | `quick_check=ok`; `foreign_key_check` sin violaciones |
| Datos persistentes | 56 ejecuciones, 7 asignaciones, 4 runs de auditoría (todos incompletos) |
| Remediación | `bac-documents-update-document-missing-owner-check` en `verified_fixed` |
| Procedencia Cloudflare | `sha256sum -c` OK |
| Tests de los validadores oficiales | 65 pruebas PASS |

## 2. Trabajo realizado

### Actividad A — Admisión individual de hallazgos

Se verificó la ruta `acceptOfficialProposal` →
`validateProposedSecurityAuditFinding` en la fase 3 (`verified`, `replace`), el
rechazo oficial y la fase 5 (pre-validación antes de la invocación
independiente). Regresiones existentes que cubren esta ruta:

- `orch-mixed-invalid-trace`: traza con segundo `entrypoint`; el registro
  válido hermano se preserva; `findings.json` PASS; ledger PASS; fases 1–6.
- `orch-envelope-fingerprint-mismatch`.

### Actividad B — Consistencia escritura/proyección

- `syncFindings` escribe y valida antes de proyectar.
- `writeValidatedJson` lanza y no publica ni toca la base si el validador
  rechaza.
- `reconcileSecurityAuditRun` reporta desfases.
- QA del run real sin discrepancias.

### Actividad C — Cobertura

Medición real: el run Standard anterior generó 38 unidades para 2 archivos; el
nuevo run generó 21 unidades para un archivo de 42 líneas. Se confirma
granularidad excesiva y un duplicado funcional (ver §5). No se aplicó fusión
semántica: la evidencia disponible no permite una equivalencia exacta sin
decidir antes una taxonomía de clases; se conservan las unidades separadas
conforme a la regla de seguridad.

### Actividad D — Presupuesto de ola

Defecto demostrado y corregido. Antes: 12 hunters en la ola 1, 5 candidatos,
6 verificadores reservados y fase 5 sin presupuesto. Cambio en
`planSecurityAuditHuntWave`:

```
launch = min(unidades, excedente_libre,
             floor((excedente_libre + reserva_validación)
                   / (1 + validadoresPorCandidato)))
```

- Rechazo seguro con `budget_cannot_reserve_critics_and_validation` cuando el
  tope deja 0 hunters.
- Deduplicación de `deferredUnits`.
- `pendingUnits` decrementado por `launch`.

La revisión independiente detectó un defecto bloqueante en el primer intento
(el tope podía exceder el excedente libre y lanzar
`SecurityAuditBudgetConfigError`); se corrigió con `min(..., rawFree, huntCap)`
y prueba de regresión.

### Verificación y despliegue

- 589 pruebas API + 22 Node + 25 Python PASS.
- Typecheck y build correctos; buildId
  `sha256:2415773d293bede076d4a1efbf82d7c2c6251ce9ae0b2a81bf97a35d04614222`.
- Respaldo previo
  `~/.local/state/opencode-software-factory/backups/control-center-2026-11-27-pre-budget.sqlite`
  (0600).
- Reinicio a las 14:10:39; `GET /api/health` 200 con `runtimeMatchesDisk=true`
  y buildId coincidente; `quick_check=ok`; 56 ejecuciones, 7 asignaciones y el
  hallazgo `verified_fixed` intactos.

## 3. Auditoría Standard real

Run `f4c5de62-7295-4f22-a98a-9bb63f1689f4`, iniciada desde el formulario con
una sola `POST /api/security-audit/runs` (202).

| Parámetro | Valor |
| --- | --- |
| Perfil | `standard` |
| Alcance | `component` sobre `src/documents.js` |
| Presupuesto | 24 invocaciones |
| Concurrencia | 1 |
| Tiempo | 60 min |
| Modo | `source-only` |

Laboratorio sintético `factory-demo-cert-min-20261127` (commit
`852a4c62dec9a7bfa7ba93192e12fd802e7b569b`), con una BOLA deliberada
etiquetada; snapshot `0cff6567…`, archivo `4b51381c…`.

| Resultado | Valor |
| --- | --- |
| Estado terminal (19:39:10Z) | `incomplete`; motivos `candidate_validation_incomplete` + `coverage_incomplete` |
| Fases | 6/6 recorridas: 1, 2, 3 y 5 con agentes; 4 y 6 generadas por el padre sin invocaciones. La cobertura no quedó certificada |
| Presupuesto | 23/24 (recon 4, hunters 6, críticos 2, verificadores 11) |
| Invocaciones | Todas `succeeded`; cero autorizaciones manuales |
| Cobertura | 21 unidades (10 covered, 1 candidate, 10 planned) |
| Hallazgos | 5 registros publicados (3 `confirmed` high, 2 `needs_validation`, 0 `rejected`); no son 3 defectos independientes (ver §5) |
| Candidato sin validar | `documents-store-owner-attribution-unverified`, por salida malformada/truncada del verificador; se conservó el gap y no se publicó como hallazgo |
| Artefactos | 7 presentes; correspondencia exacta con SQLite en fingerprints, veredictos, unidades, motivos y presupuesto |

Validadores oficiales sobre los artefactos del run:

```
validate-findings.cjs         → PASS: 5 findings valid
validate-coverage-ledger.cjs  → PASS: 21 coverage units valid
```

Comparación con el run previo `9ee25cd7`:

| Aspecto | `9ee25cd7` (previo) | `f4c5de62…` (certificado) |
| --- | --- | --- |
| Techo de presupuesto | 23/24 | 23/24 |
| Cobertura cubierta | 10 | 10 |
| `findings.json` | No publicado; run `validator_failed` | Publicado; ambos validadores PASS |
| Hallazgos publicados | Sin publicación | 5 registros |
| Fase 5 | 0–1 verificadores | Financiada: 5 verificadores |

Esta comparación no evalúa coberturas equivalentes: `9ee25cd7` auditó `src`
(2 archivos) con 38 unidades y `f4c5de62` auditó el componente
`src/documents.js` con 21 unidades; los dos runs solo comparten el techo de 24
invocaciones, de modo que sus coberturas no son directamente comparables.

## 4. Alcance certificado y no certificado

Certificado (evidencia en las secciones anteriores):

- Validación individual de hallazgos (fase 3 y fase 5).
- Publicación estructurada con los dos validadores oficiales en PASS.
- Independencia entre instancias.
- Presupuesto respetado (23/24, con verificadores de fase 5 financiados).
- Persistencia coherente (correspondencia exacta artefactos–SQLite).
- Formulario funcional (run real iniciado con una sola `POST`, 202).
- Cancelación y revalidación focalizada preservadas (histórico).
- Integridad y procedencia.

No certificado:

- Una auditoría Standard con **cobertura completa** del alcance. Es
  no certificada con 24 invocaciones. Las 21 unidades finales incluyen 6
  candidatas separadas de las 15 unidades de búsqueda. No se cuentan como
  hunters las unidades candidatas: con las 15 unidades de búsqueda y los
  6 candidatos observados, el coste orientativo de esa pasada es 4 recon +
  15 hunters + 2 críticos + 12 verificadores = 33 invocaciones (sin
  reintentos ni olas adicionales). El trabajo pendiente no se elimina para
  aparentar cobertura.

## 5. Limitaciones y defectos residuales

- **Duplicado funcional:** `bola-lectura-getDocument-sin-chequeo-propietario`
  y `documents-getdocument-bola-read` son dos `confirmed` con la misma
  ubicación (`src/documents.js:21-27`) y la misma causa raíz.
  `consolidateCandidates` produjo 0 clústeres porque las hipótesis completas no son idénticas: en el ledger ambos usan
  BOLA, pero una unidad candidata heredó la frontera de createDocument,
  mientras que el candidato describe getDocument. Además las descripciones
  y evidencias originales difieren. No se fusionó. El tercer `confirmed`,
  `documents-store-sequential-id-enumeration`, describe IDs predecibles que
  agravan el mismo defecto de autorización; no constituye un defecto
  independiente demostrado.
- **Granularidad:** 21 unidades para 42 líneas; 10 quedaron `planned` sin
  caza.
- **Candidato no validado:** salida del verificador malformada/truncada; se
  conservó el gap y no se publicó como hallazgo.
- El subdirectorio `agents/` del run quedó vacío.
- Quedan pendientes la regresión del flujo tradicional (≤ 12 invocaciones) y
  el commit/push/merge a master.

### Equivalencias detectadas y no consolidadas

Los 5 registros publicados del run `f4c5de62` son registros, no defectos
independientes: 3 `confirmed` y 2 `needs_validation`.

- Fingerprints afectados: `bola-lectura-getDocument-sin-chequeo-propietario` y
  `documents-getdocument-bola-read` (ambos `confirmed`).
- Ubicación común: `src/documents.js:21-27`.
- Causa raíz común: lectura de documento sin comprobar la propiedad del
  solicitante (autorización ausente sobre el recurso).
- Motivo de no consolidación: la clave de `consolidateCandidates` exige identidad de
  la hipótesis completa y frontera coherente. Ambos attack_class son BOLA;
  la frontera heredada y las afirmaciones textuales son diferentes.
- Decisión: se conservan separados porque compartir una traza no demuestra
  equivalencia exacta de todas las afirmaciones. No se alteró ningún artefacto
  histórico del run.

## 6. Evidencia reproducible

### Integridad, procedencia y persistencia

| Comprobación | Resultado |
| --- | --- |
| Procedencia Cloudflare (`sha256sum -c`) | OK |
| Suites de tests de los validadores oficiales | 65 pruebas PASS |
| `PRAGMA quick_check` (estado inicial y tras el despliegue) | `ok` |
| `PRAGMA foreign_key_check` | Sin violaciones |

### Ciclo de vida del servicio

| Paso | Resultado |
| --- | --- |
| Respaldo previo | `~/.local/state/opencode-software-factory/backups/control-center-2026-11-27-pre-budget.sqlite` (0600) |
| Build desplegado | `sha256:2415773d293bede076d4a1efbf82d7c2c6251ce9ae0b2a81bf97a35d04614222` |
| Reinicio | 14:10:39 |
| `GET /api/health` | 200; `runtimeMatchesDisk=true`; buildId coincidente |
| Datos tras el reinicio | 56 ejecuciones, 7 asignaciones, `verified_fixed` intactos |

### Run de certificación

| Elemento | Valor |
| --- | --- |
| Run | `f4c5de62-7295-4f22-a98a-9bb63f1689f4` |
| Inicio | `POST /api/security-audit/runs` única → 202 |
| Laboratorio | `factory-demo-cert-min-20261127`, commit `852a4c62dec9a7bfa7ba93192e12fd802e7b569b` |
| `validate-findings.cjs` | `PASS: 5 findings valid` |
| `validate-coverage-ledger.cjs` | `PASS: 21 coverage units valid` |
| Artefactos | 7 presentes |

### Regresión del presupuesto (actividad D)

| Caso | Resultado |
| --- | --- |
| 589 pruebas API + 22 Node + 25 Python | PASS |
| Defecto bloqueante del primer intento | Detectado en revisión independiente; corregido con `min(..., rawFree, huntCap)` y prueba de regresión |

## 7. Criterios de aceptación

Lista derivada de los criterios del handoff `IMPL-2026-11-27-05`; marcada con
`[x]` solo donde existe evidencia en este documento y con `[ ]` donde no.

- [x] Estado inicial íntegro: HEAD limpio, remoto sincronizado, SQLite y
  procedencia verificados (§1).
- [x] Admisión individual de hallazgos con regresiones específicas (§2,
  actividad A).
- [x] Consistencia escritura/proyección sin desfases en el run real (§2,
  actividad B).
- [x] Cobertura medida sobre el run real (§2, actividad C; §3).
- [x] Presupuesto de ola corregido, con defecto bloqueante detectado y
  corregido (§2, actividad D).
- [x] 589 pruebas API + 22 Node + 25 Python PASS; typecheck y build correctos
  (§2).
- [x] Despliegue verificado: respaldo, reinicio, health 200, datos intactos
  (§2, §6).
- [x] Auditoría Standard real con una sola `POST`, validadores oficiales en
  PASS y correspondencia artefactos–SQLite (§3, §6).
- [x] Cancelación y revalidación focalizada preservadas (histórico) (§4).
- [ ] Auditoría Standard con cobertura completa del alcance (§4: no
  certificado; aritméticamente imposible con la granularidad actual).
- [ ] Fusión del duplicado funcional (`bola-lectura-getDocument-sin-chequeo-propietario`
  / `documents-getdocument-bola-read`): requiere taxonomía de clases cerrada y
  aprobada (§5).
- [ ] Candidato sin validar resuelto
  (`documents-store-owner-attribution-unverified`): salida del verificador
  malformada/truncada; gap conservado (§5).
- [ ] Subdirectorio `agents/` del run poblado (§5).
- [ ] Regresión del flujo tradicional (≤ 12 invocaciones) (§5).
- [ ] Commit/push/merge a master (§5).
