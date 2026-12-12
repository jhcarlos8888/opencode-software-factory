# Procedimiento de pruebas reales (para ChatGPT/usuario) — FAMR fase 3

> Este documento prepara la certificación productiva. NADA de esto se ha
> ejecutado contra proveedores reales en esta sesión (prohibido). Ejecutar
> solo con autorización del usuario, presupuestos finitos y credenciales
> administradas por el operador (referencias `env:NOMBRE`; jamás pegar
> secretos en prompts, SQLite, JSON ni logs).

## Orden sugerido (de menor a mayor riesgo)
1. **Pre-checks sin inferencia**: `claude plugin validate native/dist/factory --strict`,
   `python3 native/test_pilot.py` (36/36), `npm run verify` en `control-center/`.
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


## Comandos reproducibles: gateway aislado OpenRouter + Groq (sin claves en el repo)

> Las claves las fija el OPERADOR en su entorno (jamás en archivos del repo,
> prompts ni esta documentación). El estado es un directorio aislado nuevo;
> nunca el estado activo de la fábrica original. Requiere el registro FAMR
> poblado por CLI humana (`models.py import --apply` con hashes) antes de
> arrancar: sin registro, el gateway con `REQUIRE_REGISTRY=1` no sirve nada.

```bash
cd /ruta/al/worktree/feature-claude-native-factory   # NO master
export FACTORY_STATE_DIR=/ruta/aislada/factory-state-v1   # canónica, sin symlinks
export FACTORY_GATEWAY_TOKEN="$(openssl rand -hex 16)"    # solo esta terminal
export OPENROUTER_API_KEY="..."   # operador; el gateway solo recibe el NOMBRE vía KEYENV
export GROQ_API_KEY="..."

FACTORY_GATEWAY_PORT=8787 \
FACTORY_GATEWAY_STATE_DIR="$FACTORY_STATE_DIR" \
FACTORY_GATEWAY_REQUIRE_REGISTRY=1 \
FACTORY_GATEWAY_PROVIDERS=openrouter,groq \
FACTORY_GATEWAY_UPSTREAM_OPENROUTER=https://openrouter.ai/api/v1 \
FACTORY_GATEWAY_KEYENV_OPENROUTER=OPENROUTER_API_KEY \
FACTORY_GATEWAY_PROTOCOL_OPENROUTER=anthropic \
FACTORY_GATEWAY_UPSTREAM_GROQ=https://api.groq.com/openai/v1 \
FACTORY_GATEWAY_KEYENV_GROQ=GROQ_API_KEY \
FACTORY_GATEWAY_PROTOCOL_GROQ=openai \
FACTORY_GATEWAY_MODELS="openrouter/<modelo-exacto-autorizado>,groq/<modelo-exacto-autorizado>" \
FACTORY_GATEWAY_FALLBACKS="openrouter/<exacto>=groq/<exacto>" \
node native/dist/factory/runtime/gateway.mjs
# Esperado: {"gateway":"factory-anthropic-messages","host":"127.0.0.1",...,"registry":"sqlite"}
# Salud: curl -s http://127.0.0.1:8787/healthz
# Claude Code apunta su ANTHROPIC_BASE_URL a http://127.0.0.1:8787 con el token
# de gateway como ANTHROPIC_API_KEY de la sesión (sin tocar config global a mano:
# hacerlo solo en la terminal de la prueba, nunca persistido por la fábrica).
```

Antes del arranque, el operador emite UNA credencial de ejecución por
sesión (CLI humana; solo se guarda su SHA-256):
`python3 native/scripts/models.py gateway-issue-token --state-dir <estado>
--agent cloud-arbiter --run <runCoord>` (y una por especialista/run que vaya
a usar el gateway). Claude Code de esa sesión recibe el secreto como
`ANTHROPIC_API_KEY` (solo en la terminal de la prueba, jamás persistido por
la fábrica). Con registro presente el token global del gateway ya NO
acredita identidad: sin credencial emitida/vigente ⇒ 401; credencial de un
especialista seleccionando a otro o a otro run ⇒ 403; el presupuesto se
acumula por el thread del run.

Verificaciones tras el arranque (con cuota real autorizada por el usuario):
`x-factory-agent` = especialista con pref persistida **y** `x-factory-run-id`
= run existente y activo cuyo roster incluya a ese agente (con registro
presente el gateway responde 403 sin invocar si el vínculo no existe; el
presupuesto se acumula por el thread del run); comprobar en
`<estado>/control-center/control-center.sqlite` que cada intento dejó fila en
`router_attempts` (incl. el exitoso, con `identityKnown`/`usageKnown`), que la
decisión NO fue sobrescrita por el fallback y que la reserva quedó
`settled` solo con usage observado (`settled_unknown` en caso contrario).
