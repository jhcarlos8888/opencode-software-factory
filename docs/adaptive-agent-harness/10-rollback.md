# 10 · Activación controlada y reversión — Fase 7

## Estado por defecto

**DESHABILITADO.** Ningún cambio es visible para el usuario ni para los flujos
tradicionales hasta que el propietario autorice la activación tras la
certificación E2E y la auditoría independiente.

## Activación (por ronda, reversible, sin reiniciar nada)

Opción A — API (recomendada para experimentos acotados):
```json
POST /api/executions        { "adaptiveHarness": true, … }
POST /api/work-threads/:id/continue { "adaptiveHarness": true, … }
```

Opción B — entorno (sesión del servicio, reversible con un reinicio de unidad):
```bash
# Sólo tras autorización; el servicio systemd no se toca en este trabajo
systemctl --user edit factory-control-center.service   # Environment=FACTORY_ADAPTIVE_HARNESS=1
```
Reglas: booleano estricto; el entorno NUNCA desactiva un `false` explícito por
API; valores no canónicos se ignoran (fail-closed). El modo directo y la
modalidad security-audit IGNORAN el flag y conservan sus flujos certificados.

Cada ronda con flag activo persiste `configurationSnapshot.adaptiveHarness` y
`adaptiveTier` y lo declara en el ledger ("Harness adaptativo EXPERIMENTAL
activo…"), de modo que todo resultado es auditable y distinguible.

## Reversión granular (sin despliegue)

| Nivel | Procedimiento |
| --- | --- |
| Una ronda | No enviar `adaptiveHarness` / quitar la variable: la ronda siguiente es tradicional |
| Todo el modo | No activar el flag: el código inerte no altera ningún flujo |
| Una ejecución histórica adaptativa | Sus registros siguen consultables; el ledger y los orígenes íntegros no difieren estructuralmente de los tradicionales (campos aditivos opcionales) |

## Reversión del código (rama/worktree)

```bash
git worktree remove ../opencode-software-factory-adaptive --force   # si hay cambios sin confirmar
git branch -D feature/adaptive-agent-harness                        # borrar la rama
# master nunca fue tocado: git -C <repo> log --oneline -1 → a78f5ad
```

El commit base `a78f5ad` de `master` permanece intacto; la instalación activa
(`~/.local/share/opencode-software-factory`) NO recibió despliegue alguno.
Para descartar solo los cambios posteriores dentro de la rama:
`git revert <commit>` — historial aditivo, sin `reset --hard`.

## Bases de datos y migraciones

**No hubo migraciones.** Los campos nuevos (`adaptiveHarness`, `adaptiveTier`)
son opcionales dentro del JSON de `configurationSnapshot`; runs históricos sin
ellos se leen igual. Ningún campo histórico se eliminó ni cambió de significado.

## Fallbacks

No se implementaron fallbacks que oculten errores: si la ronda adaptativa no
puede continuar, los mecanismos existentes de cancelación/recuperación
conservan la evidencia (estado explícito `failed`/`interrupted`, nunca éxito
falso). El modo tradicional nunca "toma el relevo" silenciosamente: si el flag
está activo y una fase falla, el fallo se registra como siempre.
