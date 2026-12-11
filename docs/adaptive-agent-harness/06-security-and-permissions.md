# 06 · Seguridad y permisos — Fase 5

## Auditor automático: intacto y fail-closed

El Auditor determinista (`auditor-policy.ts`, catálogos, registro) NO se
modificó en absoluto. No se confunde con el Revisor (IA) ni se debilitó:
`assessAuditorTool`, `assessOpenCodePermission`, concesiones aisladas por run,
respaldos de permisos nativos y auto-reparación desactivada permanecen.

## Análisis de oportunidades (con decisión explícita)

| Oportunidad evaluada | Decisión | Motivo |
| --- | --- | --- |
| Reducir solicitudes repetitivas de autorización legítima | Ya existía | Las autorizaciones temporales reutilizadas por operación/agente ya están implementadas y se contabilizan en el resumen de aprobaciones |
| Aprovechar autorizaciones temporales | Sin cambios | Mecanismo existente intacto; convertir en permanentes está prohibido y no se hizo |
| Recuperación acotada de evidencias | Cubierto por Fase 2 | Los originales íntegros ya están en el ledger SQLite; la vista selectiva apunta a ellos por ID |
| Herramientas más versátiles | No aplicado | Toda capacidad adicional exige validación de parámetros + pruebas negativas; sin certificación no se amplía nada |

## Permisos: prohibiciones respetadas (verificadas)

- NO se concedió ningún permiso genérico de shell ni se habilitó herramienta
  nativa prohibida.
- NO se amplió el acceso al sistema de archivos: `claudeToolPathIsAllowed`,
  `filesystem-guards`, deny de `.env*`/`.git`/`.ssh`/`.aws`/secretos, y el MCP
  interno `factory_filesystem` sin cambios.
- NO se convirtió ninguna autorización temporal en permanente.
- El flag adaptativo es un booleano validado; su activación no altera
  perfiles de permiso, `permissionMode` ni resoluciones — `resolveAgentPermissionProfile`
  se aplica igual con roster adaptativo o tradicional.
- El contenido de handoffs se trata como dato no confiable en la vista
  selectiva (advertencia por bloque); ninguna frase de un informe puede
  modificar políticas — las líneas del prompt declaran la identidad como
  autoritativa y prevaleciente, como antes.

## Pruebas negativas de seguridad incluidas

- Flag: tipos inválidos rechazados (`RangeError`); env no puede desactivar un
  `false` explícito ni activarse con valores no canónicos.
- Instrucciones maliciosas en informes: texto inerte con advertencia, sin
  elevación (prueba dedicada).
- Agente inexistente en `SOLICITAR_ESPECIALISTA` ignorado; solicitudes
  acotadas a 4; registro-only.
- Handoff ausente: sin fabricación de identidad.
- Contrato de olas y modalidad security-audit read-only: pruebas de contrato
  existentes siguen en verde (ver `08-regression-certification.md`).
