---
description: Plan de verificación del especialista Tester (comandos exactos, criterios de éxito; en el piloto no se ejecutan).
argument-hint: "[cambio o módulo a verificar]"
allowed-tools:
  - mcp__plugin_factory_filesystem__*
  - mcp__plugin_factory_context7__*
  - mcp__plugin_factory_playwright__*
---

# Verificación de la fábrica

Delega en el subagente `factory:tester` con el cambio o módulo ($ARGUMENTS) y el contexto suficiente.

En este piloto el Tester no tiene shell: entrega el **plan de verificación** (comandos exactos detectados de los archivos de build, orden, criterios de éxito y qué evidencia capturar), y declara expresamente que no ejecutó nada. Para frontend puede apoyarse en Playwright (perfil aislado; navegación/interacción/captura quedan tras la aprobación que marque el Auditor): objetivos locales o sintéticos, nunca sesiones personales ni aplicaciones autenticadas. `browser_run_code_unsafe` está denegado por diseño. No aceptes "todo verde" sin recibos reales: si necesitas ejecución, la ejecución permanece pendiente de certificación del Auditor. El Tester distingue pruebas del proyecto de scripts de verificación estructural y nunca inventa códigos de salida.
