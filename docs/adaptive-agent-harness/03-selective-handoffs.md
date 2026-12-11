# 03 · Handoffs selectivos — Fase 2

## Hallazgo corregido (H3)

Cada agente recibía el contenido COMPLETO de cada handoff previo (límite
individual 48 000 chars, `MAX_HANDOFF_OUTPUT_CHARS`, confirmado sin cambios).
En una ejecución de 5-6 agentes, las olas finales re-inyectaban hasta 4-5
informes íntegros en cada prompt (amplificación cuadrática del contexto).

## Mecanismo: vista selectiva determinista (`renderSelectiveHandoffBlock`)

Sin LLM adicional, sin coste de resumir. Con el flag activo:

- **Fidelidad primero**: un informe que cabe en el presupuesto (6 000 chars por
  defecto) viaja VERBATIM, etiquetado "CONTENIDO ÍNTEGRO". Cero transformación.
- **Informe grande**: extracto por secciones canónicas con presupuestos fijos
  (RESUMEN EJECUTIVO 1 200 · HALLAZGOS 1 200 · **VERIFICACIONES EJECUTADAS
  2 400** (prioridad, Fase 3) · PRÓXIMOS PASOS 1 200). Si el informe no usa
  secciones canónicas: extracto inicial etiquetado (2 600).
- **Árbitro técnico**: SIEMPRE recibe los handoffs íntegros — su mandato es
  comparar los informes completos. No se le aplica la vista selectiva.

## Garantías de integridad (requisitos innegociables, verificados por pruebas)

| Requisito | Cumplimiento |
| --- | --- |
| SHA-256 del original conservado | Viaja en cada bloque: "SHA-256 del original: …" (cálculo del orquestador, fuente autoritativa) |
| Longitudes originales + bytes | `contentLength` y `contentByteLength` del original en el bloque |
| Estado de truncamiento | "Truncado en origen: SÍ/NO" del ORIGINAL se propaga |
| Identidad de origen/destino, motor, modelo, sesión | Cabecera del bloque + ledger persistido (sin cambios) |
| Metadatos de integridad | `idAuthor` y `sourceIdentityVerified` del original viajan en el bloque |
| Resumen ≠ original | Etiqueta obligatoria "EXTRACTO DETERMINISTA — NO es el informe íntegro" |
| Hash de resumen distinto del original | "SHA-256 de esta vista (espacio de nombres DISTINTO del original)" |
| Originales íntegros disponibles | Persistidos en SQLite (ledger de handoffs) sin cambios; el bloque lo declara y apunta al ID |
| Contenido de informes = dato no confiable | Advertencia explícita en cada extracto; sin instrucciones de elevación de permisos |
| Compatibilidad con registros históricos | Campo aditivo en snapshot; runs antiguos sin flag se comportan igual; lectura del ledger sin cambios |

## Escalamiento y recuperación

- Handoffs ausentes/inválidos: bloque "SIN HANDOFF VÁLIDO" (nunca se fabrica
  identidad ni informe) — mismo contrato que `selectDeliverableHandoffSources`.
- Informes truncados en origen: el estado viaja; el destinatario debe tratarlo
  como incompleto (instrucción presente en el prompt).
- El mecanismo tradicional completo permanece disponible: flag apagado =
  handoffs íntegros en línea, byte a byte como hoy.

## Pruebas (`adaptive-harness.test.ts` + contrato estructural intacto)

- Informe pequeño → verbatim + etiqueta.
- Informe grande → extracto etiquetado, SHA-256 original conservado, hash de
  vista en espacio distinto, VERIFICACIONES con prioridad, contenido íntegro
  NO inyectado.
- Handoff ausente → "SIN HANDOFF VÁLIDO", sin fabricación.
- Informe con instrucciones maliciosas → texto inerte como dato, con
  advertencia de no confianza.
- Árbitro recibe íntegros (`cloud-arbiter` exento de la vista selectiva).
