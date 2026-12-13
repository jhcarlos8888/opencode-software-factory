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
2. **Perfil predeterminado**: **economic** (es el valor predeterminado del launcher, de `/factory:activate` sin argumento y de proyectos nuevos; aplicar el perfil en un proyecto sigue exigiendo tu gesto — y quien eligió otro perfil explícitamente lo conserva). balanced / premium (`quality` = alias) / custom quedan como plantillas editables; la plantilla con overrides se aplica como configuración EFECTIVA solo en ese proyecto (las asignaciones globales no se tocan).
3. **Proveedores**: estado por proveedor desde `router_status` distinguiendo configurado/conectado/catálogo/elegible/bloqueado/cuota/cooldown/privacidad; para cada cambio sugiere el comando humano exacto.
4. **Favoritos por proveedor**: lista vigente (`get_model_config`); para favoritos nuevos usa solo IDs del catálogo/registro y distingue precio cero verificado, cuota incluida y coste desconocido.
5. **Dos configuraciones, mostradas por separado** (Claude Code y OpenCode pueden tener favoritos y órdenes distintos dentro del mismo proveedor; verifica cada ruta por su protocolo — los IDs de un motor no se asumen idénticos en el otro):
   - **Claude Code**: proveedor principal, favoritos y contingencia persistida (Go vía Anthropic → OpenRouter Ember Free → Groq elegible → NVIDIA elegible → LM Studio).
   - **OpenCode**: proveedor principal, favoritos y contingencia persistida (Go del ejecutor → OpenCode Free oficial → OpenRouter → Groq → NVIDIA → LM Studio). **OpenRouter por motor**: Claude Code solo puede usar `meta/muse-ember-1.1:free`; OpenCode suma además DeepSeek/GLM/MiMo Flash de OpenRouter como favoritos — pero sus precios reales son >0 (verificados en catálogo), así que quedan **deshabilitados y bloqueados para inferencia automática** hasta verificación de ruta y tu autorización de coste por `models.py`; jamás se activan solos. Si aparecen variantes `:free` verificadas, se incorporan por el mismo canal humano.
   Por especialista: motor preferido, modelo asignado, alternativas ordenadas autorizadas, presupuesto. Todo se prepara en un JSON de propuesta (export → editar → preview con doble hash); el orden queda **persistido** en preferencias/favoritos del registro, no solo descrito. Puedes pedir preparar cambios de favoritos por proveedor, orden de modelos, orden de proveedores, modelo por especialista, perfil predeterminado, presupuesto o proveedores habilitados: se preparan igual y se aplican SOLO por tu CLI humana. Sin autorización no hay cambio silencioso de motor/proveedor, Use Balance jamás, coste marginal cero en lo económico, y ninguna petición ambigua se repite.
6. **Resumen final**: configuración actual, cambios propuestos concretos (JSON de importación listo para pegar en archivo local, si aplica), comandos exactos de terminal para aplicarlos uno a uno, bloqueos y costes desactivados. Termina recordando: «nada de esto está aplicado hasta que ejecutes el comando y yo verifique el estado persistido».
