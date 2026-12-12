---
description: "Prepara planes de benchmark de modelos/proveedores. En esta fase NO ejecuta benchmarks ni inferencia real."
argument-hint: "[proveedor/modelo]"
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__router_status mcp__plugin_factory_router__router_prefs_get
---

# /factory:benchmark — Preparación (bloqueada por diseño en esta fase)

1. Llama `router_status`/`router_prefs_get` y presenta el plan: candidatos exactos del registro, capacidades requeridas, presupuesto por invocación, modalidad (contract-test con respuestas controladas), criterios y evidencia esperada.
2. La batería de la Fase E (tareas sintéticas idénticas, métricas y ponderación) está definida en docs/claude-native-factory/13-fase-b-claude-real-y-famr.md §5. Estado explícito: BLOQUEADO — no se ha ejecutado ningún benchmark real de modelos; jamás etiquetes resultados simulados o de transporte como benchmarks ni consumas cuota sin autorización expresa del operador. El 2026-12-12 se ejecutó una batería ligera real (3 tareas de lectura/comprensión/análisis, OpenRouter free, 3/3; detalle en docs/claude-native-factory/15-mision-ii-fases-iii-vii.md §Fase IV): es evidencia parcial de UN proveedor elegible, no benchmark multiproveedor ni certificación. Toda ejecución nueva exige autorización del operador y precio gratuito reverificado.
