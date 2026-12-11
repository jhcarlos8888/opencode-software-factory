# 02 · Optimización de prompts — Fase 1

## Hallazgo corregido (H1, confirmado en AMBAS rutas)

`loadRoleInstructions` leía el cuerpo de `.opencode/agents/<id>.md` y lo inyectaba
como bloque `INSTRUCCIONES DE TU ROL:` en el prompt de usuario
(`makeAgentPrompt`). Después:

- **Claude**: `runClaudeAgent` añadía el MISMO texto en
  `systemPrompt.append` (execution.ts) → doble inclusión literal.
- **OpenCode**: la sesión se crea con `agent: agent.agentId`, así que OpenCode
  ya cargaba el mismo `.md` como system prompt nativo del agente → doble
  inclusión efectiva.

## Solución: fuente única autoritativa

Con el flag activo, el prompt de usuario ya NO contiene el cuerpo del rol;
queda una línea de trazabilidad: "INSTRUCCIONES DE TU ROL: provistas por el
motor como system prompt autoritativo (fuente única)". El texto completo del
rol sigue llegando al modelo exactamente una vez:

- OpenCode: system prompt nativo del agente (sin cambios de mecanismo).
- Claude: `systemPrompt.append` (sin cambios de mecanismo).

El flujo tradicional (flag apagado) conserva la duplicación exacta de antes:
compatibilidad total y reversión trivial.

## Alcance por rol del bloque operativo (H2)

Antes, TODOS los roles recibían el bloque operativo completo (VERIFICACIÓN
Gradle/JUnit, DIAGNÓSTICOS SEGUROS, DIAGNÓSTICOS NPM, catálogos…). Con el flag
activo:

- **Solo roles ejecutores** (`implementer`, `tester`, `build`) reciben los
  procedimientos operativos que pueden usar (Gradle/JUnit, npm, shell).
- **Todos los roles** conservan la política de seguridad universal:
  `PERMISOS Y CONTINUIDAD`, `CAPACIDADES DEL AUDITOR`, `INVENTARIO Y LIMPIEZA`,
  metadatos autoritativos, alcance persistido de auditoría y el protocolo de
  entrega con identidad canónica.

Ninguna regla se eliminó por extensión; se indicó cuándo aplica cada una
(recomendación del artículo de referencia). Las reglas condicionales
preexistentes (catálogos por perfil de permiso, tester automático, npm ci
autorizado) quedaron intactas.

## Contraste con "Unhobbling agent harnesses"

El artículo recomienda eliminar redundancias de verificación, evitar boosters y
no prescribir pasos innecesarios, PERO también conservar reglas cuando se
indica cuándo aplican y por qué. Nuestra fábrica es multimodelo (Kimi, GLM,
DeepSeek, Claude): los modelos flash pueden beneficiarse de MÁS estructura que
Opus 5.5, por lo que esta optimización solo elimina duplicación literal y
procedimientos inalcanzables para el rol — nunca contenido semántico de
seguridad o calidad. La validación de la hipótesis "los modelos flash toleran
menos estructura" queda como certificación end-to-end pendiente, no como
supuesto aplicado.

## Mediciones (estimación determinista; tokens reales pendientes)

| Rol | Prompt tradicional (chars) | Prompt adaptativo (chars) | Reducción |
| --- | --- | --- | --- |
| architect (solo lectura) | 7 416 | 5 803 | −22 % (sin handoffs previos) |
| architect con 1 handoff 12 000 chars | ~17 900 | ~8 300 | −54 % |

(Fuente: `npx tsx scripts/adaptive-benchmark.mts`, escenario A y pruebas
`adaptive-harness.test.ts`; mediciones reales de proveedor pendientes de
presupuesto autorizado.)

## Pruebas

`adaptive-harness.test.ts`:
- `traditional prompt keeps the certified behaviour` — modo apagado idéntico.
- `adaptive prompt removes the duplicated role text` — el rol no viaja duplicado.
- `adaptive prompt scopes operational procedures to executing roles only` —
  arquitecto sin Gradle/npm, con política universal intacta; tester la conserva.
- `adaptive prompt reduces context size versus the traditional prompt`.
