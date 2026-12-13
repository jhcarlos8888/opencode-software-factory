# Misión VI — Cierre de RC2 y certificación funcional

## §1 Causa real del problema del JSON: el adaptador concatenaba la sesión

Investigación (hallazgo de ChatGPT confirmado): `runClaudeNative` acumulaba
**todos** los bloques `text` de todos los mensajes del SDK
(`text += bb.text`), incluidas las narraciones intermedias previas a las
herramientas, y devolvía esa concatenación como respuesta. El campo
`result` del evento terminal exitoso del SDK se ignoraba para el texto.

Reproducción sintética (antes del fix): stream `narración → tool_use →
tool_result → mensaje final JSON → result{subtype:success, result: JSON}`
devolvía `text = narración + JSON`; `JSON.parse(text)` fallaba exactamente
como el parser estricto del orquestador. El modelo había producido un JSON
final correcto en `result`; la mezcla era nuestra. La Misión V atribuyó el
descarte solo al modelo: hipótesis refutada en su parte principal.

Corrección (`claude-adapter.mts`, colector extraído y testeable):

- `text` = **solo** el campo `result` del evento terminal `type=result`
  con `subtype=success` e `is_error≠true`.
- `transcriptText` conserva todas las narraciones como evidencia separada.
- Sin evento terminal exitoso ⇒ `sdk_terminal_missing` (jamás éxito).
- `stop_reason=max_tokens` ⇒ `sdk_truncated` (no se entrega como éxito).
- `result` no-string en un terminal «exitoso» ⇒ `sdk_result_missing`.
- Se preservan identidades observadas por turno, `toolsUsed`, eventos y
  uso (el `usage` terminal manda; si no, suma por mensajes), con caché.
- `structured_output` **sí** existe como campo opcional de
  `SDKResultSuccess` en el SDK 0.3.322 (`structured_output?: unknown`,
  sdk.d.ts:6202), junto a `outputFormat?: OutputFormat` en las opciones
  (:2058). **Errata (Misión VII §6):** la afirmación original de este
  documento («no existe») era falsa — la verificación MVI cortó la ventana
  de tipos antes de la línea 6202. Corrección: el colector lo expone tal
  cual (también en `ClaudeNativeResult.structuredOutput`), jamás como
  `text` ni sustituto del `result` terminal; activar `outputFormat` pactado
  con proveedores reales queda fuera de alcance hasta demostrar
  compatibilidad sintética por ruta.
- El parser estricto y el certificador no se debilitaron; no se fabrica JSON.

Regresiones: `test_claude_adapter_sdk_collector` (10 casos sintéticos (el 10º, Misión VII §6: `structured_output` expuesto sin sustituir `text`):
éxito con narración, transcript separado, identidad, sin terminal,
truncado, error tipado, `is_error`, result no-string, finish prematuro).

## §2 Auditoría real acotada: avances reales, certificación no alcanzada

Intentos reales con Ember gratuito (precio 0/0 y `priceVerifiedAt`
reverificados en el registro antes de cada intento; resultados conocidos en
todos, jamás reintentados a ciegas):

1. **A3**: hunter ya devuelve JSON puro (el fix funciona en real: los
   `head` del log diagnóstico empiezan en `{`), 1 unidad cubierta y
   candidato válido; el run quedó `incomplete/provider_unavailable` porque
   el especialista `reverse` (asignación canónica `opencode-go/*`,
   deshabilitada en FAMR por diseño) era `famr_blocked`. Causa localizada
   añadiendo logging al camino `famr_blocked` (antes invisible).
2. **A4**: mismo bloqueo en `reverse` + un timeout de invocación del
   cazador (defecto 120 s).
3. **A5** (harness aislado: `reverse`→Claude/Ember solo en la copia,
   timeout 600 s): cazador OK, pero `build`/`implementer` (también
   `opencode-go` canónico) `famr_blocked`.
4. **A6** (roster completo elegible solo en harness; Quick): **12
   invocaciones exitosas, 7 unidades cubiertas, 3 hallazgos**;
   `incomplete/validation_budget_exhausted`, 1 candidato sin validar y
   `unknownUsageTurns=1`.
5. **A7** (perfil standard): 3 candidatos sin validar; el proveedor free
   entró en cooldown por rate-limit (guardia `famr_blocked` en cascada para
   reviewer/build/cloud-arbiter) y 4 reservas `settled_unknown`;
   `incomplete/provider_unavailable`.

Conclusión: el pipeline completo (reconocimiento, caza, críticos,
verificación, findings) **ejecuta en real** con el adaptador corregido,
pero **no** se completó cobertura con consumo íntegramente conocido.
Conforme a la regla de la misión, la auditoría **no se certifica** y no se
ejecutó remediación (exige auditoría completa certificable; el fixture
(vuln.py sintética) quedó intacto a propósito).

Endurecimiento del log diagnóstico (§2): `FACTORY_AUDIT_DEBUG_LOG` escribe
con permisos 0600 (creación y `chmod` defensivo), rota conservando la
mitad final al superar 256 KiB, redacta patrones con pinta de secreto y
registra también `famr_blocked` y kinds de error precisos
(`sdk_terminal_missing`, `sdk_truncated`, `adapter_error`…).

## §3 Configuración efectiva de especialistas

Verificado sin consumir inferencia de pago: `opencode auth list` muestra la
credencial OpenCode Go almacenada y `opencode models` lista
`opencode-go/deepseek-v4.1-flash` y `deepseek-v4-pro` entre 31 modelos del
proveedor. La ruta OpenCode Go es, por tanto, un mecanismo real del cliente
oficial; en FAMR permanece **registrada y deshabilitada** (declarativa), y
ejecutarla consumiría la suscripción del operador — no se hizo sin
autorización de consumo. Las asignaciones originales **no** se modificaron.

Perfil operativo por capas (estado verificado por `models.py routes`):

| Capa | Ruta recomendada | Evidencia |
|---|---|---|
| Coordinador | Claude Code (sesión del operador) | — |
| Análisis read-only (architect, reviewer, reverse, cloud-arbiter) | Subagentes nativos `model: inherit` + delegación FAMR Ember free donde aplica | Delegación/auditoría reales ejecutadas con Ember (identidad y consumo reconciliados en turnos conocidos) |
| Implementación | Implementer vía OpenCode (`opencode-go/deepseek-v4.1-flash`, cliente verificado) | Lista/auth OK; ejecución real no realizada (consumo de suscripción no autorizado en esta misión) |
| Revisión independiente | Reviewer (nativo + critic de auditoría con Ember en harness) | Críticos ejecutados en intentos A6/A7 |
| QA | Tester con pruebas ejecutadas por la suite (59/59 en esta misión) | Suite nativa completa ejecutada |

`implementer` sigue bloqueado en FAMR (preferencia runtime no elegible
allí); es la excepción honesta ya documentada en Misión V §2.

## §4 LM Studio y contingencia

Una sola comprobación en esta misión: `curl 127.0.0.1:1234/v1/models` →
rc=7 (apagado). No se repitieron intentos. La contingencia
OpenRouter→LM Studio **no** está certificada: falta el sondeo real
(`scripts/lmstudio-probe.py`), la habilitación humana y la delegación FAMR
con el servidor activo. Acción del operador: iniciar LM Studio con
Qwen3-Coder-30B-A3B-Instruct y pulsar «Start Server» (1234).

## §5 REA-lite fail-closed

`rejectEscapingSymlinks` ya no trata una inspección incompleta como segura:
profundidad > 6 con contenido sin inspeccionar, > 5000 entradas,
directorio ilegible o `lstat` fallido ⇒ rechazo explícito («inspección
incompleta»). Además se rechazan archivos sensibles **dentro** del
artefacto (p. ej. `id_rsa`, `.env*`, `*.pem`) y symlinks cuyo destino sea
sensible. Se preservan cancelación por grupo de procesos
(SIGTERM→SIGKILL con pipes cerrados), timeout, concurrencia acotada por
`FACTORY_REA_MAX_CONCURRENT` y límites de salida; sin shell. Regresiones
con fixtures sintéticos en `test_rea_lite_adapter_and_playwright_launcher`
(sensible interior, profundidad excedida con symlink, >5000 entradas).

Limitación honesta: el aislamiento de REA-lite sigue apoyándose en
confinamiento canónico de entrada, allowlist de entorno, cwd=raíz, grupo
de procesos y límites enumerados; el aislamiento bwrap basado en grants
del ejecutor (sandbox del padre) no aplica al proceso MCP del plugin, que
no posee contexto de grant. Queda registrado como pendiente, no como
aislamiento de red/proceso absoluto.

## §6 README y experiencia de usuario

Actualizados `README.md`, `native/README.md` y `native/plugin/README.md`
(versión real 0.1.0-rc.2, estado de certificación, instalación, launcher,
9 MCP, 7 especialistas, modos Quick/Adaptive/Deep con precedencia crítica,
configuración efectiva por capas vía `models.py routes`, ejemplos y flujo
existentes, limitaciones, diagnóstico/troubleshooting —incluidos
`famr_blocked` OpenCode Go y el comando del sondeo LM Studio— y
actualización/rollback). Enlace a este documento y al 19. `README-legacy.md`
íntegro, sin tocar.

## §7 Release Candidate 2 — verificación

- `test_pilot.py`: **59/59** (también con `-W error::ResourceWarning`).
- `provision-provider-secrets.test.py`: **8/8**.
- `claude plugin validate` strict ×2 (artefacto y marketplace local): PASS.
- `npm run verify` (control-center): PASS (rc=0).
- `git diff --check` limpio; escaneo de patrones de secretos sobre los
  objetos Git nuevos de la misión: sin hallazgos (verificado en §7).
- Commits pequeños por sección y push normal a `master`.

## Veredicto y acciones humanas restantes

**Certificación integral: NO alcanzada.** Por componentes: núcleo con un
proveedor y delegación/auditoría parciales en real (A), contingencia
multiproveedor (B) bloqueada y auditoría/remediación (C) no certificada
por cobertura/consumo incompletos en el proveedor free. ASE sigue bloqueado.

Acciones del operador pendientes (únicas vías honestas de cierre):

1. Iniciar LM Studio (Qwen3-Coder-30B) y ejecutar
   `scripts/lmstudio-probe.py`; tras sondeo OK, habilitar el registro por
   el canal humano y probar contingencia.
2. Autorizar expresamente el consumo de suscripción OpenCode Go si se
   quiere la ruta `implementer`/`reverse` ejecutada en auditoría real con
   el roster canónico, o bien autorizar asignar esos especialistas a la
   ruta Claude/Ember (cambio de asignaciones: requiere su autorización).
3. Reintentar la auditoría real (Quick/standard) cuando el proveedor free
   no esté en cooldown, con el roster elegible que corresponda; solo con
   cobertura completa y consumo conocido podrá certificarse y remediarse.
