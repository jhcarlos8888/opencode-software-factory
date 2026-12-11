---
description: Configuración efectiva del piloto: perfil activo de proveedor/motor, y cómo cambiarlo de forma segura.
allowed-tools: mcp__plugin_factory_delegate__delegate_status
---

# Configuración del piloto

Llama a `delegate_status` y reporta: perfil activo (`active`), motor auxiliar efectivo (`auxEngine`), perfiles disponibles, ruta de `profiles.json` y si se usan los valores por defecto.

- **Cambiar perfil o modelos**: es edición humana de `profiles.json` (junto al estado aislado) y de las asignaciones por especialista en la BD aislada. El modelo no modifica perfiles ni asignaciones.
- **Interfaz y modelo de esta sesión**: los eliges tú con `/model` y tu gateway; este plugin no toca `~/.claude/settings.json` ni credenciales, y tus alias actuales (opus/sonnet/haiku) permanecen intactos.
- Advertencia conocida: el gateway propio reporta ventana de contexto no reconocida para `deepseek-v4.1-flash` (aviso no bloqueante documentado en Fase 6).
- El perfil Anthropic directo requiere autorización expresa de presupuesto y tu credencial, nunca versionada.

No muestres contenido de credenciales ni de configuración global.
