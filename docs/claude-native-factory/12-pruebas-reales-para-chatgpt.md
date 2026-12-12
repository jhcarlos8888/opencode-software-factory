# Procedimiento de pruebas reales (para ChatGPT/usuario) — FAMR fase 3

> Este documento prepara la certificación productiva. NADA de esto se ha
> ejecutado contra proveedores reales en esta sesión (prohibido). Ejecutar
> solo con autorización del usuario, presupuestos finitos y credenciales
> administradas por el operador (referencias `env:NOMBRE`; jamás pegar
> secretos en prompts, SQLite, JSON ni logs).

## Orden sugerido (de menor a mayor riesgo)
1. **Pre-checks sin inferencia**: `claude plugin validate native/dist/factory --strict`,
   `python3 native/test_pilot.py` (30/30), `npm run verify` en `control-center/`.
2. **Descubrimiento declarado**: `python3 native/dist/factory/scripts/models.py discover --state-dir <ESTADO>`
   y revisión de `quota-view` (todo nace deshabilitado, coste desconocido).
3. **OpenCode Free (solo elegibilidad, jamás upstream de Claude)**: verificar
   que el selector lo marca `cost_class=free` con `connection_ref` nulo y que
   el gateway lo deniega (403 prefijo `opencode/`). No certifica disponibilidad.
4. **Claude + OpenRouter vía gateway**: levantar el gateway con upstream
   OpenRouter autorizado por el operador (envs `FACTORY_GATEWAY_*`), proyecto
   sintético mínimo, `max_tokens` tope bajo, comprobar: decisión/asiento en
   `decisions-view`, identidad observada, usage conocido o `settled_unknown`,
   cancelación real (Ctrl-C ⇒ proceso upstream abortado, no solo estado).
5. **Groq y NVIDIA autorizados**: `provider-connect` con referencia `env:` de
   cada uno; una petición sintética por proveedor; verificar traducción de
   herramientas (tool_use/tool_result ida y vuelta) y streaming.
6. **Failover**: forzar 429 en el primer upstream (clave sin cuota en un
   sandbox) y verificar: intento registrado, cooldown de proveedor, segunda
   petición servida por el fallback sin golpear al caído, checkpoint en BD.
7. **Cuota compartida**: dos modelos del mismo proveedor; agotar uno y
   verificar que el cooldown de proveedor protege también al hermano.
8. **Remediación/revalidación**: tras un fallo 401 simulado, `provider-revoke`
   y `provider-connect` de nuevo; `recover-model --reason` solo por canal humano.
9. **Checkpoints**: reiniciar Claude Code con el plugin instalado desde
   `native/dist` (marketplace local) y repetir 4–6 en el worktree
   `feature/claude-native-factory`; nada en master ni en configuración global.

## Criterios de certificación (todos deben cumplirse, con evidencia)
- Identidad observada == solicitada en adaptador y gateway; consumo registrado
  o marcado desconocido (jamás 0 inventado).
- Ningún secreto en BD/logs/recibos (búsqueda de patrones sobre la evidencia).
- Cancelación detiene el proceso real; failover nunca a mitad de stream.
- Bloqueos fail-closed reproducidos con BD corrupta y sin registro.
Si cualquier criterio falla, la funcionalidad queda BLOQUEADA y se documenta
en 07/08/09; no se declara verde sin evidencia fresca.
