---
description: "Prepara planes de benchmark de modelos/proveedores. En esta fase NO ejecuta benchmarks ni inferencia real."
argument-hint: "[proveedor/modelo]"
disable-model-invocation: true
allowed-tools: mcp__plugin_factory_router__router_status mcp__plugin_factory_router__router_prefs_get
---

# /factory:benchmark — Preparación (bloqueada por diseño en esta fase)

1. Llama `router_status`/`router_prefs_get` y presenta el plan: candidatos exactos del registro, capacidades requeridas, presupuesto por invocación, modalidad (contract-test con respuestas controladas), criterios y evidencia esperada.
2. Estado explícito: BLOQUEADO — los benchmarks de modelos y la activación del gateway son etapas posteriores controladas por el usuario/ChatGPT; jamás etiquetes resultados simulados como benchmarks reales ni consumas cuota sin autorización expresa.
