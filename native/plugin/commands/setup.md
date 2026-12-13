---
description: Asistente guiado de configuración de la fábrica (sin activar por sí solo; ver /factory:activate).
allowed-tools:
  - mcp__plugin_factory_ledger__get_model_config
  - mcp__plugin_factory_router__router_status
  - mcp__plugin_factory_filesystem__*
argument-hint: "[qué quieres configurar: proveedores|favoritos|especialistas|contingencia|perfil]"
---

# Configuración guiada de Software Factory

Este comando prepara y explica cambios; NO los aplica. La aplicación de asignaciones/modelos/favoritos/proveedores es solo por la CLI humana transaccional de `models.py` en la terminal del usuario (export → editar → import preview → import --apply con doble hash → revert si hace falta). La activación del proyecto es `/factory:activate`. Nunca pidas claves API en la conversación: conectar/revocar proveedores es `models.py provider-connect|provider-revoke` ejecutado por el usuario en su terminal (referencias seguras, jamás valores en el chat).

Flujo según lo pedido ($ARGUMENTS) — si viene vacío, haz el recorrido completo Etapa A→G de `/factory:activate` en modo preparación:

1. **Descubrimiento proporcional**: lee manifiesto/build/tests y convenciones del proyecto (acotado); resume lenguaje, framework, build y pruebas.
2. **Perfil**: economic (recomendado por defecto, sin aplicar sin consentimiento) / balanced / premium (`quality` = alias) / custom, como plantilla editable de asignaciones; si la plantilla tiene overrides, se aplica como configuración EFECTIVA solo en este proyecto (las asignaciones globales no se tocan).
3. **Proveedores**: estado por proveedor desde `router_status` distinguiendo configurado/conectado/catálogo/elegible/bloqueado/cuota/cooldown/privacidad; para cada cambio sugiere el comando humano exacto.
4. **Favoritos por proveedor**: lista vigente (`get_model_config`); para favoritos nuevos usa solo IDs del catálogo/registro y distingue precio cero verificado, cuota incluida y coste desconocido.
5. **Especialistas y contingencia**: por especialista (motor, modelo asignado, alternativas ordenadas autorizadas, presupuesto si existe); orden de contingencia por defecto Go-cuota → Free → OpenRouter-cero → Groq/NVIDIA elegibles → LM Studio, ajustable. Sin autorización no hay cambio silencioso de motor/proveedor, Use Balance jamás, y ninguna petición ambigua se repite.
6. **Resumen final**: configuración actual, cambios propuestos concretos (JSON de importación listo para pegar en archivo local, si aplica), comandos exactos de terminal para aplicarlos uno a uno, bloqueos y costes desactivados. Termina recordando: «nada de esto está aplicado hasta que ejecutes el comando y yo verifique el estado persistido».
