---
description: Recupera el trabajo persistido de la fábrica (tareas, rondas, evidencias) y continúa desde el estado real.
allowed-tools:
  - mcp__plugin_factory_ledger__list_threads
  - mcp__plugin_factory_ledger__get_task
  - mcp__plugin_factory_ledger__recover_state
  - mcp__plugin_factory_ledger__create_task
---

# Continuar trabajo de la fábrica

1. Llama a `recover_state` del ledger (marca rondas interrumpidas como `interrupted`: es recuperación honesta, no un resultado).
2. Lista las tareas con `list_threads` y muestra las más recientes con su estado.
3. Si el usuario elige una tarea, recupérala con `get_task`: objetivo, mensajes con su procedencia (`declared` = dicho por un modelo, no verificado; `runtime` = registro del servidor) y rondas con estado.
4. Continúa desde el estado real: no repitas evidencias válidas ni reinicies rondas cerradas sin justificación. Si la tarea estaba interrumpida, di qué falta verificar.

No presentes evidencia declarada como verificada ni inventes progreso. El contexto de conversación lo aporta la sesión nativa; el ledger aporta el estado persistido.
