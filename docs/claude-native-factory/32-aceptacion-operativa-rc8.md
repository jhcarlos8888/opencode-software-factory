# 32 — Aceptación operativa definitiva RC8

Alcance: corregir solo defectos reproducibles que impedían trabajar (§1), aceptación funcional
sintética con rutas autorizadas de coste cero (§2), preview/hashes definitivos (§3) y entrega (§4).
Commits: `6bdd760` (cuota Go / toolsVerified / auth sin residuos) y `ce18958` (auth oficial del
ejecutor + permisos nativos). Sin RC9, sin ASE, sin certificación integral. La propuesta económica
definitiva sigue **sin aplicar** (gesto humano del propietario).

## §1 Defectos corregidos (todos reproducidos antes del arreglo)

1. **Cuota Go indistinguible del catálogo** (`6bdd760`): un `429`/cooldown vigente en
   `opencode-go-claude` bloqueaba las delegaciones Claude marcando el síntoma como
   «coordinador» genérico. Ahora `coordinator_go_quota_exhausted` deja evidencia
   (`coordinator-quota-go.json`) y la nota `catalogo-ok-cuota-no-verificada`; el catálogo
   correcto ya no se confunde con cuota disponible.
2. **Delegaciones reales sin verificar herramientas** (`6bdd760`): `routerGuard` con
   `requireTools: true` en Claude y OpenCode reales; un candidato sin capacidad de herramientas
   declarada y verificada jamás ejecuta (`tools-not-verified`). Go-Claude y los flashes OpenCode
   quedan fuera hasta verificación honesta del propietario.
3. **Credenciales del ejecutor aprovisionadas por un mecanismo inexistente** (`ce18958`):
   OpenCode v2 no usa `auth.json` (guarda credenciales en su BD). `provisionOpenCodeAuth`
   usa el mecanismo oficial: `opencode auth export` en el anfitrión → filtro por
   `FACTORY_OPENCODE_AUTH_PROVIDERS` → `auth import` en el perfil aislado → `auth logout` de
   toda credencial retirada (jamás se conservan; los valores viajan solo en memoria entre
   procesos hijos). Además fija un puerto efímero propio (`service set port`) en el perfil:
   el puerto del servicio gestionado es compartido con el anfitrión y sin puerto propio
   `auth import/export` fallan al intentar arrancar el servicio en el puerto ocupado
   (reproducido: `Managed service port … already in use`).
4. **Permisos de sesión que dejaban sin herramientas a los `serve` nativos** (`ce18958`):
   las reglas *focused* (deny-all + solo `factory_filesystem_*`) presuponen el MCP adjunto que
   solo existe en el runtime del control-center; en los `serve` del delegate/audit la sesión
   quedaba sin ninguna herramienta usable (turnos vacíos / `provider.free-limit` reproducidos
   con bisect: mínimo ✓, agent ✓, permissions ✗). `buildNativeReadOnlyPermissionRules`
   permite la lectura nativa acotada (read/glob/grep/list), deniega rutas sensibles y toda
   mutación/ejecución/delegación; el sandbox bwrap de solo lectura sigue siendo la frontera
   primaria cuando hay grant.

## §2 Aceptación funcional sintética (estado temporal propio, rutas $0)

Corrida completa final: `/tmp/factory-acceptance-4oajbuta/evidence.json` — veredicto
`{"claudeDelegationSucceeded": true, "opencodeDelegationSucceeded": true}`, ronda `succeeded`.

- Registro sintético aplicado con doble hash por la CLI humana (`models.py import` +
  `--apply`); estado productivo jamás tocado.
- Perfil ejecutor aprovisionado: integraciones presentes `[opencode, openrouter]`
  (groq/nvidia del anfitrión no entran; nada retirado se conserva).
- Verificación directa de herramientas OpenCode Free: sondeos `opencode run --standalone`
  observados hoy con rc=0 y herramienta de lectura ejecutada (evidencia reutilizada de
  `/tmp/factory-acceptance-c9b7u9xb/evidence.json`, sin consumir inferencia nueva en la
  corrida final); solo tras esa verificación se marcó `toolsVerified` en el registro sintético.
- `factory-claude start` con perfil `economic` (claude simulado solo para cableado; gateway
  real derivado del registro) → activación, desactivación y reactivación del proyecto ✓.
- Delegación Claude real: semilla Go-Claude sin verificar ⇒ contingencia FAMR a
  `openrouter/meta/muse-ember-1.1:free` (`effectiveModelId` observado = Ember $0), eventos
  `delegation-famr-contingency` + `usage-tokens` + `handoff-observed`. En la corrida sintética
  se usó la vía de operador documentada sin sandbox (no hay sesión emisora de grants en el
  estado sintético); en producción rige grant o esa misma vía explícita del operador.
- Delegación OpenCode real (ruta Free, independiente de la cuota Go): `mode: real`, sesión
  persistida, estado `succeeded`, evento `usage-tokens`.
- Reconciliación: `get_usage` = 2 delegaciones ejecutadas; agentes `succeeded`; ronda cerrada
  `succeeded`. Ningún resultado ambiguo se reintentó jamás.

Bloqueos externos que permanecen (no son defectos del código): cuota/verificación Go-Claude
pendiente de reset y verificación del propietario; el tier gratuito de OpenCode puede devolver
`provider.free-limit` en ráfagas (error terminal honesto, sin reintento); aplicación de la
propuesta canónica pendiente del gesto humano.

## §3 Preview y hashes definitivos

- Propuesta canónica intacta (preview sin aplicar): `configHash=2c0b5145f5ba0f0004b6cf60040a9a8d6…`,
  `proposalHash=426066e7de4f52403bb6d812426063f30502ef57a302e50b70c26edbca589e7c`, estado PREPARADA.
- Artefactos (sha256): `delegate.mjs` `99a86fb29c36c93ae164a80ae129efdf3fdfca0d88764fe94d2fdb6cc96d783c`,
  `audit.mjs` `a23e3e47b696083e2ce4499b462bed1a5d8be8ac705905d8013c885c82f924b0`,
  `factory-claude.sh` `bae5b0e07b22303a5533b66d8273a4da30c0fd282d6a8cbb20814d1e496f73fc`,
  marketplace `dc18a8bb7080feb7f1cd629b88facf89b71a9609950cd5f3e425709172250304`.
- Plugin instalado sincronizado con el build productivo (md5 idénticos repo/caché:
  delegate `4ff1083d…`, audit `08c1dbe2…`; `plugin update` no sincronizaba la caché —
  fue necesario desinstalar y reinstalar).
- Suites: pilot **84/84**, orchestration **666/666 + 22/22**.

## §4 Entrega

Comando diario: `factory-claude start <proyecto>` (coordinador por catálogo, gateway derivado
del registro, activación del perfil y resumen antes del hijo interactivo).
Pendiente solo del propietario: (1) aplicar la propuesta económica con ambos hashes;
(2) tras el reset de cuota Go, verificar herramientas de Go-Claude/OpenCode antes de marcarlas.
No se declara certificación integral.

## §5 Cierre administrativo (sobre master `91ca0da`)

RC8 se acepta como **versión experimental funcional**. No se inicia otra misión de desarrollo
(ni RC9 ni ASE). Antes de aplicar la propuesta económica definitiva:

- **Evidencia de herramientas de `opencode/muse-ember-1.1-free` revisada y suficiente**: sondeo
  directo `opencode run --standalone` con rc=0 y herramienta de lectura observada, más la
  delegación real `mode: real` (sesión `ses_d8e86f02affer8bQHZQZS3OEq5`) que leyó `TOKEN.txt`
  y reprodujo su contenido exacto. Cumple el criterio existente (capacidad `tools` observada +
  `toolsVerified`), el mismo patrón que los modelos ya verificados de la propuesta. La marca de
  tiempo de la verificación vive en la evidencia preservada (el esquema de la propuesta no
  admite `toolsVerifiedAt`; `validate` lo rechaza).
- **Actualización exclusiva del modelo** en la propuesta definitiva (respaldo
  `model-proposal-economico-definitivo.json.bak-20261213172709`): únicamente
  `models[16].capabilities.tools=true` y `models[16].eligibility.toolsVerified=true`.
  Diff profundo contra el respaldo: exactamente esas dos rutas. Se conservan los 27 favoritos,
  las 7 asignaciones, el perfil `economic` predeterminado (7/7), los modelos de pago
  deshabilitados y las asignaciones originales intactas. `validate` OK.
- **Reserva de la delegación OpenCode**: terminó exitosamente, pero con reserva
  `settled_unknown` de 100.000 tokens (`usage: null`, `unknown: true`). **No se declara consumo
  exacto ni certificación integral.**
- **Evidencias preservadas** en ubicación privada y persistente (permisos 600, sin secretos):
  `~/.local/state/factory-gateway/acceptance-evidence-rc8-91ca0da/` (`evidence-final-4oajbuta.json`,
  `evidence-probe-c9b7u9xb.json`, `RESUMEN.md`, `SHA256SUMS`).
- **Preview regenerado** (sin aplicar; el registro canónico no se modificó):
  `configHash=2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c` (sin cambios),
  `proposalHash=edce49806d104f4552f1f528206ac11c17796b50679470ff8306c1d0ea99d86d` (vigente).

Aplicación humana (único gesto pendiente, en tu terminal):

```bash
python3 native/models.py import \
  --state-dir ~/.local/state/factory-gateway \
  --file ~/.local/state/factory-gateway/proposals/model-proposal-economico-definitivo.json \
  --apply \
  --expect-hash 2c0b5145f5ba0f0004b6cf60040a9a8d6db27cd0e53a5744f0717616c21ea83c \
  --expect-proposal-hash edce49806d104f4552f1f528206ac11c17796b50679470ff8306c1d0ea99d86d
```

Arranque diario y primera sesión:

```bash
factory-claude start <tu-proyecto>   # coordinador por catálogo + gateway + perfil; verifica la línea de resumen
```

Primera sesión: crea primero una tarea **Quick** de solo lectura (sin delegación) y confirma
en el ledger que la ronda queda registrada; después una tarea **Adaptive** pequeña (p. ej.
`architect`+`build`) y revisa identidad de modelo, eventos `usage-tokens` y estado final antes
de declarar éxito. Ninguna inferencia nueva se ejecutó en este cierre administrativo.
