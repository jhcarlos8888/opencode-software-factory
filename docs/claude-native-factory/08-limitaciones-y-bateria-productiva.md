# Limitaciones técnicas exactas y batería de pruebas productivas

Fecha: 2026-12-11. Estado tras las rutas productivas (commits hasta el cierre de este ciclo).

## 1. Limitaciones técnicas EXACTAS (con evidencia; comportamiento seguro conservado)

### Grants auto-permitidos persistentes (perfiles por ejecución)

- **Evidencia técnica**: la API de hooks de plugin no ofrece un retorno de la decisión del prompt de permiso nativo. `PreToolUse` puede devolver `allow|deny|ask`; la decisión humana del prompt pertenece al harness y **no fluye de vuelta a ningún hook del plugin**. El evento `PermissionRequest` corre junto a `canUseTool`/`--permission-prompt-tool` y "gana el primero que decide", pero es un observador para el plugin, no una fuente de decisiones registrables. Por tanto, un plugin NO puede registrar aprobaciones nativas como grants persistentes, y aceptar grants desde argumentos del modelo está prohibido por diseño (regla de la Fase 2, verificada por `test_ledger`).
- **Comportamiento seguro conservado**: ask-gating estructural para toda escritura/shell/persistencia + inventario de solo lectura (`list_grants`, desde `historicalPermissionInventory` real).
- **Desbloqueo posible** (requiere decisión del usuario): (a) siembra humana de la tabla `auditor_inspection_grants` por un canal autenticado operado por la persona (CLI local), o (b) integración a nivel SDK (`canUseTool`) fuera del plugin, donde sí existe el retorno de decisión.

### Motor Claude en las rutas productivas

- **Estado 2026-12-12 (superado parcialmente; ver `13-…md`)**: la delegación Claude productiva ya existe vía subproceso SDK/CLI contra el gateway FAMR loopback (`FACTORY_NATIVE_CLAUDE_REAL=1` + URL loopback + presupuesto ≤ pref; credencial efímera; reserva única en el gateway; identidad normalizada). La invocación del SDK **en proceso** con credenciales ambientales fue eliminada a propósito (saltaba FAMR y filtraba credenciales generales): sin gateway ni módulo de contrato explícito, el motor Claude es fail-closed (`claude_gateway_required`). Verificado: contrato, sintético con CLI real y 1 ejecución real gratuita (OpenRouter). El invocador del backend `execution.ts`/`createSecurityAuditInvoker` sigue acoplado a RuntimeState (hueco histórico ya no bloqueante para la ruta nativa).
- **Limitación restante**: la revalidación focalizada de remediación con verificadores Claude exige contrato o identidad vía gateway por intento; sin ellos permanece fail-closed. La certificación integral del motor Claude sigue pendiente (Fase F).

### Sandbox bwrap

- **Evidencia técnica**: el propio orquestador real rechaza `sandboxed-source-and-local-only` con `sandbox_not_implemented` (fail-closed por diseño; ninguna autorización aparente lo habilita). La sonda bwrap productiva pertenece a la capa de ejecución del backend y queda detrás de la autorización de ejecución real.

### Recibos

- Propiedad demostrada: append atómico por recibo (`O_APPEND`), aislamiento por sesión, cadena hash por archivo con modo verificación que reporta el índice alterado exacto. **NO** se afirma inmutabilidad de SO (un root local puede reescribir cualquier archivo); la cadena detecta, no previene.

## 2. Batería de pruebas productivas (listas para autorización controlada)

Todas usan un **proyecto temporal de prueba** (fixture desechable) y las rutas productivas YA implementadas; la autorización no exige reescribir funcionalidad — solo fijar variables de entorno del operador.

### PR-A — Delegación real OpenCode (1 especialista)

| Parámetro | Valor |
|---|---|
| Proyecto | temporal (p. ej. fixture Spring Boot mínimo o el que indiques) |
| Ruta/herramientas | `run_delegation` (ledger: `create_task`+`start_run` previos) |
| Variables del operador | `FACTORY_NATIVE_OPENCODE_REAL=1`, `FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS=<tope>`, (opcional `FACTORY_NATIVE_OPENCODE_REAL_BINARY` si el binario no está en PATH) |
| Modelo exacto | el de la asignación autoritativa del especialista (p. ej. `opencode-go/deepseek-v4.1-flash` para architect) |
| Presupuesto máximo | sugerido: 20.000 tokens; **cantidad de invocaciones**: 1; **duración máxima**: 90 s (timeout ya cableado) |
| Permisos | read-only del backend (`buildOpenCodePermissionRules("read-only",true,true)`): sin edit/shell/subagent; secretos denegados |
| Criterios de éxito | respuesta con `mode:"real"`, sessionId auténtica persistida, `usage-tokens` modo real dentro del tope, handoff observado con hash, evento `delegation-executed` |
| Cancelación | `cancel_run` desde el ledger → interrupt+DELETE+SIGTERM verificados (ya probado en controlado) |
| Rollback | la ronda queda `failed`/`cancelled` en la BD aislada; cero efecto en el servicio activo |

### PR-B — Auditoría real perfil quick

| Parámetro | Valor |
|---|---|
| Proyecto | temporal con alcance declarado (`scopePaths`) |
| Ruta | `audit_run_real` profile quick |
| Variables | `FACTORY_NATIVE_AUDIT_REAL=1`, `FACTORY_NATIVE_AUDIT_BUDGET_TOKENS=<tope>`, `FACTORY_NATIVE_AUDIT_INVOCATION_TIMEOUT_MS` |
| Roster/modelos | los de `agent_assignments` (autoritativos); motor claude falla cerrado hasta portar el adaptador (documentado) — para un run completo quick, asigna roster opencode |
| Presupuesto máx. | tope de tokens + 12 invocaciones (presupuesto del orquestador, reservas incluidas); duración máx. 10 min |
| Criterios de éxito | run `real-*` con 6 fases completas, ambos validadores oficiales pass, `tokensUsed ≤ tope`, hallazgos persistidos |
| Evidencias | `audit_get_run`, artefactos oficiales en la BD aislada, `evaluate_certification` |
| Cancelación | `audit_cancel_run` (interrupción en el siguiente punto de control) |
| Rollback | run marcado incomplete/cancelled_by_user; BD aislada desechable |

### PR-C — Remediación/revalidación real (tras PR-B con hallazgo confirmado)

- Corrección manual del archivo por la sesión principal (con permiso nativo del usuario) → `audit_remediation_real {auditRunId,fingerprint}` → doble verificador cross-engine, evidencia nativa de lectura, transición `verified_fixed`/`rejected` con recibos; presupuesto por verificación: 2 invocaciones ≤ 30.000 tokens.

### PR-D — Sesión extendida end-to-end (opcional, tras PR-A/PR-B)

- Comandos `/factory:*` sobre el proyecto temporal con tu gateway actual; presupuesto acotable con `--max-turns`.

**Orden de autorización sugerido**: PR-A → PR-B → PR-C → PR-D. Ninguna consume cuota sin las variables del operador fijadas; sin ellas, todas las rutas están bloqueadas (probado).
