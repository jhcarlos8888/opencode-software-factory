---
description: Activa Software Factory para este proyecto y guía la primera configuración (asistente por etapas).
allowed-tools:
  - mcp__plugin_factory_ledger__get_model_config
  - mcp__plugin_factory_router__router_status
  - mcp__plugin_factory_filesystem__*
  - Bash(node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs:*)
argument-hint: "[perfil: economic|balanced|premium|custom]"
---

# Activar la fábrica en este proyecto

La activación es **por proyecto**, idempotente y reversible. Este comando NO puede habilitar un plugin que no esté cargado: si no ves los MCP de factory, la instalación inicial debe resolverse primero con el mecanismo oficial (`scripts/install-factory.sh` en terminal + reiniciar la sesión) — dilo claramente en vez de simular activación.

## Etapa A — Descubrimiento proporcional del proyecto
Con lectura acotada (raíz y manifiestos, nunca escaneo gigantesco): lenguaje/framework probable, sistema de build y pruebas, `CLAUDE.md`/convenciones existentes, si es repo Git (y su raíz). Resume en pocas líneas; si falta evidencia, dilo.

## Etapa B — Perfil operativo
Presenta las opciones y tu recomendación: **economic** (modelos ligeros verificados; **perfil predeterminado** del launcher y de este comando sin argumento — un proyecto con otro perfil explícito conserva el suyo —, jamás aplicada a un proyecto sin tu gesto de activación), **balanced**, **premium** (`quality` es alias histórico aceptado), **custom**. Si el argumento ya trae un perfil válido, úsalo y confírmalo.

## Etapa C — Proveedores (estado real, sin secretos)
Con `router_status` (y `get_model_config` si hace falta) clasifica cada proveedor: no configurado / configurado / conectado / catálogo disponible / elegible / bloqueado / cuota conocida o desconocida / cooldown / privacidad. Reutiliza las referencias seguras existentes; **jamás pidas una API key en la conversación** — conectar/revocar es por la CLI humana `models.py provider-connect|provider-revoke` en terminal (dile el comando exacto si hace falta).

## Etapa D — Favoritos por proveedor
Muestra los favoritos vigentes por proveedor (precio cero verificado, cuota incluida o coste desconocido, distinguidos; nunca declares gratuito un modelo solo por su nombre) y pregunta cuáles marcar. Los IDs deben salir del catálogo/registro existente, jamás inventados.

## Etapa E — Siete especialistas
Muestra por especialista: motor preferido, modelo asignado actual, favoritos, alternativas y presupuesto si existe. Conserva la opción explícita «mantener la configuración actual». Recuerda: la asignación mostrada NO es el modelo heredado por los subagentes nativos de Claude Code.

## Etapa F — Contingencia
Presenta el orden propuesto de contingencia por motor (Claude Code: Go vía Anthropic → OpenRouter Ember Free → Groq/NVIDIA elegibles → LM Studio; OpenCode: Go del ejecutor → OpenCode Free oficial → OpenRouter → Groq/NVIDIA → LM Studio), ajustable por especialista/proyecto y **persistido en el registro** (preferencias `preferredModels` + favoritos por motor), no solo descrito aquí. Sin autorización expresa no se cambia de motor/proveedor, no se habilita Use Balance y no se repiten peticiones ambiguas.

## Etapa G — Resumen y confirmación (antes de aplicar NADA)
Presenta: configuración actual, cambios propuestos (modelo/perfil activado/favoritos si los pidió), bloqueos, estado del gateway, costes adicionales desactivados. Las asignaciones/modelos SOLO cambian por la CLI humana transaccional — entrégale al usuario el comando exacto (`models.py export` → editar → `import` preview → `import --apply --expect-hash … --expect-proposal-hash …`, con `revert` disponible) y NUNCA declares un cambio como aplicado sin ver el estado persistido después (vuelve a consultar `get_model_config`).

## Aplicar la activación del proyecto
Solo con la confirmación del usuario en esta conversación (este comando ES su instrucción expresa de activación; no autoriza proveedores ni costes), ejecuta únicamente el marcador de proyecto:

`node ${CLAUDE_PLUGIN_ROOT}/runtime/project-activation.mjs activate --project <raíz-del-proyecto> --profile <perfil-elegido>`

(es idempotente; conserva datos al desactivar). Después verifica con `status` del mismo script y muéstrale el resultado real: raíz canónica, perfil, activa sí/no. Recuérdale: la recuperación automática en reaperturas la hace el hook SessionStart en sesiones nuevas; si esta sesión arrancó antes de instalar el plugin, debe reiniciarla para que hooks/MCP se carguen.

Nunca escribas secretos, nunca toques asignaciones canónicas del usuario sin el canal humano, y no ejecutes auditorías ni inferencias externas como parte de la activación.
