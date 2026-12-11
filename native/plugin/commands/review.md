---
description: Revisión independiente consultiva de un cambio o diff por el especialista Reviewer.
argument-hint: "[ruta, rango de commits o descripción del cambio]"
allowed-tools: mcp__plugin_factory_filesystem__*
---

# Revisión independiente de la fábrica

Delega en el subagente Reviewer del plugin (`factory:reviewer`) con un objetivo delimitado, el contexto suficiente y los criterios de aceptación. Pásale el diff o la descripción del cambio; si hace falta el diff exacto, obténlo tú primero y adjúntalo.

Reglas:
- Entrega solo lectura: no apliques correcciones durante la revisión.
- El informe del Reviewer debe terminar en exactamente uno de sus cuatro estados finales obligatorios; transmítelo sin suavizarlo.
- Registra las verificaciones no ejecutadas como no ejecutadas. No conviertas la revisión en certificación.
- Un APROBADO con verificación pendiente no existe: si faltan verificaciones requeridas, el estado es BLOQUEADO — VERIFICACIÓN INCOMPLETA.
