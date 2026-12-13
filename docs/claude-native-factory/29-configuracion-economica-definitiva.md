# 29 — Configuración económica definitiva del propietario (RC8)

> Sobre `ac43242`, versión `0.1.0-rc.8` (sin RC9 ni ASE). La propuesta económica
> de RC8 queda **superada y no debe aplicarse**. La nueva propuesta está
> preparada y **no aplicada**; su aplicación es solo del propietario por la CLI
> humana `native/models.py` con doble hash. No se declara certificación integral.

## 1. Verificaciones de identificadores (clientes oficiales, 2026-12-13)

- **OpenCode Go (cliente `opencode models`):** existen
  `opencode-go/deepseek-v4.1-flash`, `opencode-go/glm-5.3-flash`,
  `opencode-go/mimo-v2.6-flash`, `opencode-go/muse-ember-1.1-free`.
- **OpenCode Free (mismo catálogo):** `opencode/deepseek-v4.1-flash-free`,
  `opencode/mimo-v2.6-flash-free`, `opencode/hy4-flash-free`,
  `opencode/muse-ember-1.1-free`.
- **Go vía Anthropic para Claude Code (`GET /v1/models` del endpoint oficial):**
  los IDs son los mismos sin prefijo (`deepseek-v4.1-flash`, `glm-5.3-flash`,
  `mimo-v2.6-flash`, `muse-ember-1.1-free`) — verificado, no asumido.
- **OpenRouter:** `meta/muse-ember-1.1:free` con pricing prompt/completion `0`
  y `tools` entre sus parámetros soportados (API pública de modelos).
- **Inferencia Go:** un único sondeo mínimo (1 token, con herramienta declarada)
  devolvió **HTTP 429 — cuota semanal Go agotada** (reset en ~3 h; Use Balance
  NO activado). Por tanto las herramientas Go-Claude quedan
  `toolsVerified=false` hasta que el operador las verifique tras el reset; la
  selección FAMR cae entonces a OpenRouter (fail-closed honesto).
- **Groq:** el registro ya documenta incompatibilidad verificada con
  herramientas (TPM/chat) salvo single-shot; ambos `gpt-oss-20b/120b` quedan
  favoritos **deshabilitados**.
- **NVIDIA:** sin clave ni prueba en esta máquina: proveedor/modelo registrados
  deshabilitados y marcados SIN VERIFICAR (el ID proviene de la matriz del
  propietario; no se afirma disponibilidad/precio/términos).

## 2. Matriz solicitada vs. configuración efectivamente soportada

| Pedido | Soporte efectivo en la propuesta |
|---|---|
| Go favoritos ambos motores (4 Flash) | Registrados y favoritos: ruta OpenCode `opencode-go/*` (declarativa del ejecutor, deshabilitada en FAMR por diseño) y ruta Claude nueva `opencode-go-claude/*` (**activa** vía gateway Anthropic; herramientas pendientes de verificación por cuota 429) |
| OpenCode Free (4 IDs) | Registrados/favoritos `opencode/*-free`, **deshabilitados declarativos** (inferencia solo en el ejecutor OpenCode; no reenrutados a Claude ni vía gateway) |
| OpenRouter Ember ambos motores | Activo para Claude (gateway); favorito también para OpenCode (ejecutor con su propia clave OpenRouter) |
| Groq 20B/120B ambos motores | Favoritos deshabilitados (incompatibilidad de herramientas verificada); 20B priorizado en orden sobre 120B |
| NVIDIA Flash | Favorito deshabilitado SIN VERIFICAR; MiMo Flash de NVIDIA no aparece: no inventado |
| LM Studio ambos motores | Proveedor habilitado en la propuesta; modelo activo con `toolsVerified=true` (evidencia RC7/RC8); sin descargas |
| Economic predeterminado | Launcher `start`/`activate`, `project-activation`, `/factory:activate` y `/factory:setup` actualizados; proyectos con perfil explícito intactos |
| Contingencia persistida por motor | `agentPrefs.preferredModels` = cadena ordenada exacta por agente + `ranking=agent-preferred-first`, `allowEngineChange=false`; grupos FAMR: Go(0) → Free(2) → local(3) |
| Coordinador Go con cadena automática | `factory-claude start` y `coordinator auto`: sondeo mínimo a Go (caché 1 h, sin secretos) → OpenRouter (clave solo en entorno del proceso) → LM Studio; `--settings` por proceso, config global intacta; sin migración de sesión activa (recuperación por sesión nueva + SessionStart) |

Correcciones a la propuesta anterior: 24 favoritos (antes 4) independientes
por motor; OpenRouter ya no se describe como OpenCode (harness Claude real y
favorito OpenCode separado); prefs alineadas con la matriz (motor/modelo/
cadena); default `economic` en código; proveedor `opencode-go-claude` nuevo
para la ruta Claude→Go por su protocolo oficial (no `harness:any`).

## 3. Propuesta definitiva (preparada, NO aplicada)

`~/.local/state/factory-gateway/proposals/model-proposal-economico-definitivo.json`
(`validate` OK: 24 favoritos, 7 asignaciones; preview «Asignaciones: cambios 0»).

| Hash | Valor |
|---|---|
| `configHash` | `2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c` |
| `proposalHash` | `4fe61441e43133faab0f705236a5e52112ae114485d843028824645656407391` |

Aplicación (solo el propietario, terminal humana; el import crea respaldo
0600 y admite `revert`):

```bash
python3 native/models.py import --state-dir ~/.local/state/factory-gateway \
  --file ~/.local/state/factory-gateway/proposals/model-proposal-economico-definitivo.json \
  --apply --expect-hash 2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c \
  --expect-proposal-hash 4fe61441e43133faab0f705236a5e52112ae114485d843028824645656407391
```

Si el estado canónico cambia antes de aplicar, los hashes caducan: regenerar
con un preview (sin `--apply`) y usar los nuevos. Verificado tras el preview:
registro canónico intacto (LM Studio sigue deshabilitado; favoritos canónicos
siguen vacíos; OpenRouter único activo).

Gateway para la ruta Claude→Go (tras aplicar la propuesta):

```bash
FACTORY_GATEWAY_PROVIDERS=opencode-go-claude,openrouter,lmstudio factory-claude gateway start
# La clave Go se toma solo para el proceso gateway: OPENCODE_GO_API_KEY del
# entorno/archivo de secretos o, en su defecto, el ANTHROPIC_AUTH_TOKEN que tu
# sesión de Claude Code ya usa (jamás se escribe en estado ni logs).
```

## 4. Código tocado

- `native/runtime/router-guard.mts`: `opencode-go-claude` entra en el grupo de
  contingencia 0 (misma suscripción Go, protocolo Anthropic).
- `native/runtime/project-activation.mts` + `scripts/factory-claude.sh`:
  predeterminado `economic` (antes `balanced`) en activación, primer uso de
  `start` y registro de activaciones.
- `scripts/factory-claude.sh`: selección automática de coordinador en
  `start` y nuevo `coordinator auto` (sondeo Go con caché, OpenRouter, LM
  Studio); `coordinator lmstudio` manual se conserva.
- `scripts/run-factory-gateway.sh`: mapeo/upstream por defecto del proveedor
  `opencode-go-claude` (+ groq/nvidia genéricos), modelos por defecto según
  proveedores pedidos y rescate de clave Go solo en proceso.
- `/factory:setup` muestra las dos configuraciones (Claude Code / OpenCode)
  por separado y la preparación de cambios posteriores por el canal humano;
  `/factory:activate` declara economic predeterminado y contingencia persistida.

## 5. Verificación (comandos reales)

- `pytest` **78/78** (76 + `test_rc9_coordinator_auto_go_and_fallback` +
  `test_rc9_economic_mechanism_on_copy`: favoritos por motor, perfil efectivo
  con motores alineados, Groq bloqueado `provider-not-authorized`, orden
  Go→LM Studio en `route_select`, globales intactas, coordinator Go OK sin
  secreto en archivo y fallback a LM Studio). Defaults actualizados a economic.
- `python3 -W error::ResourceWarning -m unittest native.test_pilot` → OK (78).
- `python3 scripts/provision-provider-secrets.test.py` → OK (8/8).
- `bash scripts/verify-factory.sh` → PASS. `control-center npm run verify` →
  665+22 ✓. `claude plugin validate --strict` → PASS.
- Dry-run del gateway con `opencode-go-claude`: mapeo de clave resuelto (solo
  nombre impreso).
- Sin auditoría cloud ejecutada en esta entrega.

## 6. Límites honestos y pendientes del propietario

- Herramientas Go-Claude sin verificar hasta el reset de cuota Go y una prueba
  del operador (entonces: marcar `toolsVerified=true` en esos modelos por
  export/import humano). Hasta entonces la contingencia Claude usa OpenRouter.
- NVIDIA y Groq quedan deshabilitados a propósito (sin verificar/incompatibles
  con herramientas); habilitarlos exige verificación/corrección humana previa.
- Elegibilidad temporal: `priceVerifiedAt`+90d / `quotaVerifiedAt`+30d
  (vencen a principios de 2027 según la propuesta); renovar por el canal humano.
- RC8 sigue sin certificación integral; ASE bloqueado. Sin RC9.
