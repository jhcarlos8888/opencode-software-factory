---
description: Configuración efectiva del piloto: perfil activo de proveedor/motor, y cómo cambiarlo de forma segura.
allowed-tools: mcp__plugin_factory_delegate__delegate_status
---

# Configuración del piloto

Llama a `delegate_status` y reporta: perfil activo (`active`), motor auxiliar efectivo (`auxEngine`), perfiles disponibles, ruta de `profiles.json` y si se usan los valores por defecto.

- **Cambiar perfil o modelos**: es edición humana de `profiles.json` (junto al estado aislado) y de las asignaciones por especialista en la BD aislada. El modelo no modifica perfiles ni asignaciones.
- **Interfaz y modelo de esta sesión**: los eliges tú con `/model` y tu gateway; este plugin no toca `~/.claude/settings.json` ni credenciales, y tus alias actuales (opus/sonnet/haiku) permanecen intactos.
- La ruta Claude real **no** es un perfil: exige gates del operador en el entorno del proceso (`FACTORY_NATIVE_CLAUDE_REAL=1` + URL loopback del gateway vía `scripts/factory-claude.sh gateway start` o `scripts/run-factory-gateway.sh` con carga estricta de secretos), presupuesto persistido y sandbox bwrap (o reconocimiento explícito sin sandbox). Sin eso, la delegación Claude queda bloqueada por defecto — es lo esperado, no un fallo de instalación. `scripts/factory-claude.sh start` nunca hereda el reconocimiento sin sandbox.
- Perfil y registro FAMR se administran con la CLI humana `models.py` (canal humano, ver `/factory:models`); este comando solo consulta.
- **MCP externos del manifiesto** (`native/plugin/.mcp.json`): `context7` (HTTP oficial, sin clave) y `playwright` (stdio `@playwright/mcp@0.0.78` fijado, `--headless --isolated`, ejecutable Chromium del caché local vía `${HOME}`). Cambiarlos es edición humana del manifiesto + rebuild del plugin; este comando no los arranca ni los para. REA no está en el manifiesto base (coste medido); registrarlo en tu scope (`rea mcp add --agent claude-code`) es acción tuya en terminal.

No muestres contenido de credenciales ni de configuración global.
