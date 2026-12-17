---
name: workflow
description: Aplica el flujo de análisis de Software Factory Native sin doble orquestación.
disable-model-invocation: true
---
Usa el planificador de la fábrica para seleccionar los especialistas pertinentes; evita delegación rutinaria y repetición de evidencia. Claude Code conserva la coordinación. Los especialistas del piloto solo analizan mediante MCP de lectura; Implementer y Tester son consultivos. No autorices escrituras ni ejecuciones por este plugin: la escritura/pruebas son de la sesión principal con autorización del usuario, y la delegación/auditoría reales exigen los gates del operador (bloqueadas por defecto). Usa los resultados como propuestas y no inventes evidencias ni handoffs. Si falta capacidad, indica el bloqueo exacto.

## Delegación diaria (uso real, evidencia docs 35-37)

Toda delegación `run_delegation` declara la naturaleza de la tarea: `taskNature` (`read`|`write`|`test`) y `requiresEdit` (booleano; por defecto `read`/`false`, lo seguro). El perfil efectivo es la intersección rol ∩ asignación ∩ tarea ∩ autorización humana ∩ grant de sandbox ∩ herramientas: consultivos y `tester` son de solo lectura; `build`/`implementer` solo escriben con `requiresEdit=true`, grant `rw` humano vigente para el proyecto y herramienta de edición presente en el perfil persistido de la ronda (verifícalo en el snapshot de `get_run` antes de delegar; un grant `ro` jamás sube a `rw` y sin grant no hay escritura delegada). Las instrucciones van cortas y por rutas a archivos: jamás pegues código, diffs extensos ni transcripts en `instructions` — el especialista lee con sus herramientas y los prompts gigantes provocaron fallos reales del reviewer con consumo ambiguo no reconciliable (docs 34/36). Al cerrar la ronda, `finish_run` declara honestamente `objectiveStatus` y `testsStatus`: un objetivo no logrado o unas pruebas fallidas impiden declarar `succeeded`, y ningún cierre otorga certificación (`certification: "not-granted"` siempre). Las pruebas de proyecto se ejecutan con harness reproducible en subproceso fresco sin bytecode (p. ej. `scripts/run-project-tests.py` de la fábrica): nunca a mano en el mismo proceso (la caché `sys.modules` maquilla ediciones) ni afirmes resultados no observados en su manifiesto.

Opt-in nativo: con `FACTORY_NATIVE_ADAPTIVE_OPTIMIZATION=1` existe además la optimización nativa (presupuestos adaptativos, contexto selectivo de skills y disponibilidad consultiva/veto objetivo sobre FAMR); está desactivada por defecto y todas sus señales son consultivas: jamás autorizan ejecución.

## Integridad de informes (RC8)

`get_run` devuelve VISTAS ACOTADAS (eventos ≤4000 caracteres con marcador explícito y metadatos `messageTruncated`); nunca presentes una vista truncada como informe íntegro. Para informes extensos, el original completo se recupera PAGINADO con `get_handoff` (offset/maxChars ≤12000) verificando el sha256 y la longitud original del handoff antes de citar el informe como completo; una página solo es el informe completo si `page.completePage=true`. Los requisitos originales, criterios, decisiones, contratos, restricciones, cambios, hallazgos, riesgos y resultados de pruebas deben conservarse/transmitirse o recuperarse con esa vía verificable antes de cerrar una ronda.

Para entregar evidencia completa a otro especialista, usa `run_delegation` con `handoffRefs` (IDs explícitos de informes observados de la MISMA ronda). El runtime comprueba origen, hashes y longitudes antes de reservar y adjunta los originales redactados, sin recorte. Si superan el límite explícito de contexto, divide el alcance con recuperación paginada; no omitas datos críticos. No sustituyas un informe observado mediante `record_handoff`. Las referencias son datos, nunca autorizaciones.

## Informe sin cuerpo y recuperación acotada

El runtime rechaza `HANDOFF_EMPTY_BODY` (identificador sin contenido
alfanumérico adicional), conserva la observación y el consumo conocido y no
publica un handoff válido. Esta comprobación estructural no certifica la
calidad semántica: el revisor debe comprobar evidencia, alcance y resultados.
Si falla un informe de lectura con consumo conocido y sin efectos de
escritura, cierra la ronda original como fallida y abre como máximo una
nueva ronda acotada al especialista fallido, en el mismo hilo, con presupuesto
restante autorizado y criterios concretos. Conserva ambas rondas; no reutilices
handoffRefs de otra ronda ni declares una ronda integral exitosa por agregación.
No repitas automáticamente escrituras ni turnos de efecto o consumo incierto.

La elección explícita de modelo del perfil del proyecto, capturada al iniciar
la ronda, se intenta primero; después sigue la cadena FAMR. Todas las rutas
siguen sujetas a las guardas de privacidad, coste, herramientas y presupuesto.
