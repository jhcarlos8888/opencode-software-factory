#!/usr/bin/env bash
# factory-claude — launcher operativo de Software Factory (Misión III §4).
# Unifica estado nativo (FACTORY_NATIVE_STATE_DIR), gateway FAMR y Claude Code
# con el plugin, sin decenas de variables manuales ni secretos en el repo.
#
#   factory-claude init [STATE_DIR]      inicializa el estado nativo canónico
#   factory-claude doctor [STATE_DIR]    identidad del estado + salud MCP/gateway
#   factory-claude gateway start|stop|status [STATE_DIR]
#   factory-claude start [PROYECTO]      gateway + Claude Code con el plugin
#   factory-claude coordinator [lmstudio] [PROYECTO] [-- args]
#                                        Claude Code con el coordinador en LM Studio local
#                                        (settings por proceso; config. global intacta)
#   factory-claude config [STATE_DIR]    configuración efectiva (sin valores secretos)
#   factory-claude recover [STATE_DIR]   recuperación de ejecuciones interrumpidas
#   factory-claude update                reconstruir artefacto (con respaldo) + validar
#   factory-claude rollback              restaurar el último artefacto respaldado
#   factory-claude install [--dry-run]   instalación de usuario (symlink + plugin oficial)
#   factory-claude activate [PROYECTO] [--profile economic|balanced|premium|custom]  (quality = alias de premium)
#   factory-claude deactivate [PROYECTO]
#   factory-claude project-status [PROYECTO]
#
# Estado por defecto: ~/.local/state/factory-gateway (FACTORY_NATIVE_STATE_DIR lo sustituye).
# El sandbox es obligatorio en la ruta Claude real: este launcher NUNCA fija
# FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL (si viene heredada, la retira y avisa).
set -euo pipefail

# Resolver el destino REAL del script antes de derivar rutas: el instalador
# crea ~/.local/bin/factory-claude como symlink a este archivo; sin resolverlo,
# REPO_ROOT apuntaría al directorio del enlace (p. ej. ~/.local) y el plugin
# resuelto sería inexistente o ajeno. Sigue la cadena de symlinks de forma
# portable (readlink -f no existe en todos los sistemas).
REAL_SCRIPT="${BASH_SOURCE[0]}"
while [[ -L "$REAL_SCRIPT" ]]; do
  _link_dir="$(cd "$(dirname "$REAL_SCRIPT")" && pwd)"
  REAL_SCRIPT="$(readlink "$REAL_SCRIPT")"
  [[ "$REAL_SCRIPT" == /* ]] || REAL_SCRIPT="$_link_dir/$REAL_SCRIPT"
done
SCRIPT_DIR="$(cd "$(dirname "$REAL_SCRIPT")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
DIST="$REPO_ROOT/native/dist"
STATE_DEFAULT="${FACTORY_NATIVE_STATE_DIR:-$HOME/.local/state/factory-gateway}"
BACKUPS_DIR="${FACTORY_BACKUPS_DIR:-$HOME/.local/state/factory-integration-backups}"

err() { echo "ERROR: $*" >&2; exit 2; }
info() { echo "$*"; }

ensure_token() {
  local state="$1" tok_file="$1/gateway-token"
  if [[ -f "$tok_file" ]]; then
    [[ "$(stat -c '%a' "$tok_file")" == "600" ]] || err "gateway-token debe ser 600; ajústalo o elimínalo para regenerarlo."
    cat "$tok_file"
  else
    local tok; tok="$(openssl rand -hex 32)"
    ( umask 077; printf '%s' "$tok" > "$tok_file" )
    chmod 600 "$tok_file"
    printf '%s' "$tok"
  fi
}

plugin_is_installed() {
  command -v claude >/dev/null 2>&1 || return 1
  claude plugin list 2>/dev/null | grep -q "factory@factory-local"
}


write_coordinator_settings() { # $1=file $2=base $3=model $4=token(opcional; vacío = sin clave en el archivo)
  FACTORY_COORD_FILE="$1" FACTORY_COORD_BASE="$2" FACTORY_COORD_MODEL="$3" FACTORY_COORD_TOKEN="${4:-}" python3 -c 'import json,os; m=os.environ["FACTORY_COORD_MODEL"]; e={"ANTHROPIC_BASE_URL":os.environ["FACTORY_COORD_BASE"],"ANTHROPIC_MODEL":m,"ANTHROPIC_DEFAULT_OPUS_MODEL":m,"ANTHROPIC_DEFAULT_SONNET_MODEL":m,"ANTHROPIC_DEFAULT_HAIKU_MODEL":m,"CLAUDE_CODE_SUBAGENT_MODEL":m}
t=os.environ.get("FACTORY_COORD_TOKEN","")
if t: e["ANTHROPIC_AUTH_TOKEN"]=t
json.dump({"env":e},open(os.environ["FACTORY_COORD_FILE"],"w"),indent=2)'
  chmod 600 "$1"
}

coordinator_go_token() { # token Go SOLO para el proceso (settings del operador); jamás se imprime ni persiste
  [[ -f "$HOME/.claude/settings.json" ]] || return 0
  python3 -c 'import json,sys
try:
    e=json.load(open(__import__("os").path.expanduser("~/.claude/settings.json"))).get("env",{})
    sys.stdout.write(e.get("ANTHROPIC_AUTH_TOKEN") or e.get("ANTHROPIC_API_KEY") or "")
except Exception: pass' 2>/dev/null || true
}

coordinator_probe_go() { # $1=state → ok|ko. Caché 1h (FACTORY_COORDINATOR_PROBE_TTL) sin secretos.
  local state="$1" cache="$state/coordinator-probe.json" ttl="${FACTORY_COORDINATOR_PROBE_TTL:-3600}" cached=""
  if [[ -f "$cache" ]]; then
    cached="$(FACTORY_PROBE_FILE="$cache" FACTORY_PROBE_TTL="$ttl" python3 -c 'import json,os,time
try:
    d=json.load(open(os.environ["FACTORY_PROBE_FILE"]))
    print(("ok" if d.get("ok") else "ko") if time.time()-float(d.get("checkedAt",0))<int(os.environ["FACTORY_PROBE_TTL"]) else "")
except Exception: print("")' 2>/dev/null || true)"
    [[ -n "$cached" ]] && { echo "$cached"; return 0; }
  fi
  local base="${FACTORY_COORDINATOR_GO_URL:-https://opencode.ai/inference/go/anthropic}" tok code ok=false
  tok="$(coordinator_go_token)"
  if [[ -n "$tok" ]] && command -v curl >/dev/null 2>&1; then
    code="$(curl -s -o /dev/null -w '%{http_code}' -m 15 -A "Claude-Code/1.0" -H "Authorization: Bearer $tok" -H "anthropic-version: 2023-06-01" -H "x-opencode-session: factory-coordinator" -H "content-type: application/json" -d '{"model":"deepseek-v4.1-flash","max_tokens":1,"messages":[{"role":"user","content":"ok"}]}' "${base%/}/v1/messages" 2>/dev/null || true)"
    [[ "$code" == "200" ]] && ok=true
  fi
  unset tok
  FACTORY_PROBE_FILE="$cache" FACTORY_PROBE_OK="$ok" FACTORY_PROBE_CODE="${code:-}" python3 -c 'import json,os,time; json.dump({"checkedAt":time.time(),"ok":os.environ["FACTORY_PROBE_OK"]=="true","http":os.environ.get("FACTORY_PROBE_CODE",""),"kind":"go-deepseek-flash","note":"sondeo minimo de 1 token; sin secretos"},open(os.environ["FACTORY_PROBE_FILE"],"w"),indent=2)' 2>/dev/null || true
  if $ok; then echo ok; else echo ko; fi
}

pick_coordinator_settings() { # $1=state → COORD_FILE/COORD_KIND (orden §5: Go→OpenRouter→LM Studio)
  local state="$1"
  mkdir -p "$state"
  if [[ "$(coordinator_probe_go "$state")" == "ok" ]]; then
    COORD_FILE="$state/coordinator-go-settings.json"; COORD_KIND="go-deepseek-flash"
    write_coordinator_settings "$COORD_FILE" "${FACTORY_COORDINATOR_GO_URL:-https://opencode.ai/inference/go/anthropic}" "${FACTORY_COORDINATOR_GO_MODEL:-deepseek-v4.1-flash}" ""
    info "coordinador: OpenCode Go DeepSeek V4.1 Flash (cuota incluida disponible; sin clave en el archivo: se hereda la de tu sesión de Claude Code). Capas separadas: el coordinador no cambia asignaciones de especialistas."
    return 0
  fi
  local _orkey="${OPENROUTER_API_KEY:-}"
  if [[ -z "$_orkey" && -f "$HOME/.config/software-factory/secrets/providers.env" ]] && grep -q '^OPENROUTER_API_KEY=' "$HOME/.config/software-factory/secrets/providers.env" 2>/dev/null; then
    _orkey="$(sed -n 's/^OPENROUTER_API_KEY=//p' "$HOME/.config/software-factory/secrets/providers.env" | head -n 1)"
  fi
  if [[ -n "$_orkey" ]]; then
    COORD_FILE="$state/coordinator-openrouter-settings.json"; COORD_KIND="openrouter-ember-free"
    write_coordinator_settings "$COORD_FILE" "https://openrouter.ai/api" "meta/muse-ember-1.1:free" ""
    export ANTHROPIC_AUTH_TOKEN="$_orkey"; unset ANTHROPIC_API_KEY
    unset _orkey
    info "coordinador: OpenRouter Muse Ember Free (gratuito verificado; la clave viaja solo en el entorno de este proceso, jamás en archivos). Capas separadas: el coordinador no cambia asignaciones de especialistas."
    return 0
  fi
  COORD_FILE="$state/coordinator-lmstudio-settings.json"; COORD_KIND="lmstudio"
  write_coordinator_settings "$COORD_FILE" "${FACTORY_COORDINATOR_LMSTUDIO_URL:-http://127.0.0.1:1234}" "${FACTORY_COORDINATOR_LMSTUDIO_MODEL:-qwen3-coder-30b-a3b-instruct-q4km-autoround}" "lmstudio-local"
  info "coordinador: LM Studio local (OpenCode Go sin cuota/inalcanzable y sin clave OpenRouter en este entorno). Capas separadas: el coordinador no cambia asignaciones de especialistas."
}

cmd_coordinator() { # coordinator [lmstudio] [PROYECTO] [-- args...]
  local mode="${1:-lmstudio}"; shift || true
  [[ "$mode" == "lmstudio" || "$mode" == "auto" ]] || err "modalidad de coordinador no soportada: $mode (lmstudio|auto: auto = Go si hay cuota → OpenRouter Ember → LM Studio, la misma selección que start)"
  local project="${1:-$PWD}"; shift || true
  local extra_args=()
  if [[ "${1:-}" == "--" ]]; then shift; extra_args=("$@"); fi
  [[ -d "$project" ]] || err "proyecto inexistente: $project"
  local state="${FACTORY_NATIVE_STATE_DIR:-$STATE_DEFAULT}"
  mkdir -p "$state"
  if [[ "$mode" == "auto" ]]; then
    pick_coordinator_settings "$state"
    cd "$project"
    export FACTORY_NATIVE_STATE_DIR="$state" FACTORY_STATE_DIR="$state"
    if [[ "${FACTORY_CLAUDE_USE_INSTALLED:-}" == "1" ]] || plugin_is_installed; then
      exec claude --settings "$COORD_FILE" "${extra_args[@]}"
    else
      exec claude --settings "$COORD_FILE" --plugin-dir "$DIST/factory" "${extra_args[@]}"
    fi
  fi
  local model="${FACTORY_COORDINATOR_LMSTUDIO_MODEL:-qwen3-coder-30b-a3b-instruct-q4km-autoround}"
  local base="${FACTORY_COORDINATOR_LMSTUDIO_URL:-http://127.0.0.1:1234}"
  local f="$state/coordinator-lmstudio-settings.json"
  write_coordinator_settings "$f" "$base" "$model" "lmstudio-local"
  info "coordinador LM Studio: $base (modelo $model) vía --settings por proceso ($f); la configuración global de Claude Code NO se toca."
  info "capas: este coordinador es SOLO el modelo de la sesión principal (y el heredado por subagentes nativos); las asignaciones de especialistas y las contingencias FAMR del gateway no cambian."
  cd "$project"
  export FACTORY_NATIVE_STATE_DIR="$state" FACTORY_STATE_DIR="$state"
  if [[ "${FACTORY_CLAUDE_USE_INSTALLED:-}" == "1" ]] || plugin_is_installed; then
    exec claude --settings "$f" "${extra_args[@]}"
  else
    exec claude --settings "$f" --plugin-dir "$DIST/factory" "${extra_args[@]}"
  fi
}

rpc_once() { # runtime.mjs toolName jsonArgs stateDir [cwd]
  local script="$1" tool="$2" args="$3" state="$4" cwd="${5:-$REPO_ROOT}"
  printf '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"%s","arguments":%s}}\n' "$tool" "$args" \
    | (cd "$cwd" && FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/$script") \
    | head -n 1
}

db_path() { echo "$1/control-center/control-center.sqlite"; }

cmd_init() {
  local state="${1:-$STATE_DEFAULT}"
  mkdir -p "$state"; chmod 700 "$state"
  rpc_once ledger.mjs create_task '{"objective":"factory-claude init"}' "$state" >/dev/null
  [[ -f "$(db_path "$state")" ]] || err "la inicialización no creó la BD en $state"
  info "OK: estado nativo inicializado en $state"
  info "BD: $(db_path "$state")"
  python3 "$REPO_ROOT/native/models.py" quota-view --state-dir "$state" >/dev/null \
    && info "Registro FAMR legible (models.py quota-view OK; sin asignaciones hasta que las prepares por el canal humano)." \
    || info "AVISO: el registro FAMR aún no tiene proveedores (esperado en una instalación nueva)."
}

cmd_doctor() {
  local state="${1:-$STATE_DEFAULT}"
  info "== Software Factory — doctor =="
  info "stateDir: $state"
  if [[ -f "$(db_path "$state")" ]]; then
    python3 - "$state" <<'PY'
import sqlite3,sys,pathlib
state=pathlib.Path(sys.argv[1]); db=state/"control-center/control-center.sqlite"
c=sqlite3.connect(f"file:{db}?mode=ro",uri=True)
tabs={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
def n(t): return c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] if t in tabs else "-"
print(f"BD nativa: OK (router_models={n('router_models')}, providers={n('router_providers')}, asignaciones={n('agent_assignments')}, tareas={n('work_threads') if 'work_threads' in tabs else '-'})")
PY
  else
    info "BD nativa: AUSENTE (ejecuta: factory-claude init)"
  fi
  if [[ -f "$(db_path "$state")" ]]; then
    info "-- ledger_status:"; rpc_once ledger.mjs ledger_status '{}' "$state" | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["result"]["content"][0]["text"][:500])' || info "(ledger no respondió)"
    info "-- router_status:"; rpc_once router.mjs router_status '{}' "$state" | python3 -c 'import json,sys; r=json.load(sys.stdin); d=json.loads(r["result"]["content"][0]["text"]); print("stateDir:",d.get("stateDir"),"| source:",d.get("stateSource"),"| proveedores autorizados:",d.get("authorizedProviders"))' || info "(router no respondió)"
  fi
  info "-- gateway:"
  if [[ -f "$state/gateway.port" ]] && curl -fsS --max-time 3 "http://127.0.0.1:$(cat "$state/gateway.port")/healthz" >/dev/null 2>&1; then
    curl -fsS --max-time 3 "http://127.0.0.1:$(cat "$state/gateway.port")/healthz"; echo
  else
    info "detenido (factory-claude gateway start)"
  fi
  # Misión IV §1.3: Chromium para Playwright MCP (detección, jamás descarga)
  if [[ -f "$DIST/factory/runtime/playwright-launch.mjs" ]]; then
    if pl="$(FACTORY_PLAYWRIGHT_LAUNCHER_DRYRUN=1 node "$DIST/factory/runtime/playwright-launch.mjs" 2>/dev/null)"; then
      info "-- playwright: Chromium detectado: $(printf '%s' "$pl" | python3 -c 'import json,sys; print(json.load(sys.stdin)["executable"])' 2>/dev/null || echo "$pl")"
    else
      info "-- playwright: SIN Chromium compatible (instala con \`npx playwright install chromium\` o fija FACTORY_PLAYWRIGHT_EXECUTABLE; la fábrica jamás descarga)"
    fi
  fi
  # Misión IV §4: contingencia LM Studio (local, preparada; servidor = app del operador)
  if curl -fsS --max-time 2 "http://127.0.0.1:1234/v1/models" >/dev/null 2>&1; then
    info "-- lmstudio: servidor local ACTIVO en 127.0.0.1:1234 (proveedor sigue deshabilitado en registro hasta habilitación humana expresa)"
  else
    info "-- lmstudio: servidor apagado (contingencia preparada y deshabilitada). Activación exacta: abre LM Studio → carga el modelo GGUF → pestaña Local Server → Start Server (1234); verifica con este doctor y solo entonces habilita el proveedor por CLI humana."
  fi
  if [[ "${FACTORY_NATIVE_CLAUDE_REAL:-}" == "1" ]]; then info "gate Claude real: ACTIVO en este entorno"; else info "gate Claude real: inactivo (la sesión 'start' lo activará solo para ese proceso)"; fi
  if [[ -n "${FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL:-}" ]]; then info "AVISO: FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL está heredada; el perfil operativo la ignora/retira."; fi
}

gw_default_models() { # espejo de run-factory-gateway.sh (defaults sin secretos)
  local provs="${1:-openrouter}" out=""
  [[ "$provs" == *"opencode-go-claude"* ]] && out="opencode-go-claude/deepseek-v4.1-flash,opencode-go-claude/glm-5.3-flash,opencode-go-claude/mimo-v2.6-flash,opencode-go-claude/muse-ember-1.1-free"
  [[ "$provs" == *"openrouter"* ]] && out="${out:+$out,}openrouter/meta/muse-ember-1.1:free"
  [[ "$provs" == *"groq"* ]] && out="${out:+$out,}groq/openai/gpt-oss-20b,groq/openai/gpt-oss-120b"
  [[ "$provs" == *"nvidia"* ]] && out="${out:+$out,}nvidia/z-ai/glm-5.3-flash"
  [[ "$provs" == *"lmstudio"* ]] && out="${out:+$out,}lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround"
  echo "${out:-openrouter/meta/muse-ember-1.1:free}"
}
gw_config_fingerprint() { # huella de la configuración NO secreta solicitada (§3)
  local provs="${FACTORY_GATEWAY_PROVIDERS:-openrouter}"
  local models="${FACTORY_GATEWAY_MODELS:-$(gw_default_models "$provs")}"
  local lmup="${FACTORY_GATEWAY_UPSTREAM_LMSTUDIO:-http://127.0.0.1:1234/v1}"
  local orup="${FACTORY_GATEWAY_UPSTREAM_OPENROUTER:-https://openrouter.ai/api/v1}"
  printf '%s|%s|%s|%s' "$provs" "$models" "$lmup" "$orup" | python3 -c 'import hashlib,sys;print(hashlib.sha256(sys.stdin.read().encode()).hexdigest())'
}
gw_write_fingerprint() { # $1=state $2=fingerprint
  local provs="${FACTORY_GATEWAY_PROVIDERS:-openrouter}"
  local models="${FACTORY_GATEWAY_MODELS:-$(gw_default_models "$provs")}"
  FACTORY_GW_FP="$2" FACTORY_GW_PROVS="$provs" FACTORY_GW_MODELS="$models" FACTORY_GW_FILE="$1/gateway-config.json" python3 -c 'import json,os,datetime; json.dump({"fingerprint":os.environ["FACTORY_GW_FP"],"providers":os.environ["FACTORY_GW_PROVS"],"models":os.environ["FACTORY_GW_MODELS"],"updatedAt":datetime.datetime.now(datetime.timezone.utc).isoformat()},open(os.environ["FACTORY_GW_FILE"],"w"),indent=2)'
}
cmd_gateway_start() {
  local state="${1:-$STATE_DEFAULT}"
  [[ -f "$(db_path "$state")" ]] || err "estado no inicializado en $state (factory-claude init)"
  local fp_now; fp_now="$(gw_config_fingerprint)"
  if [[ -f "$state/gateway.port" ]] && curl -fsS --max-time 2 "http://127.0.0.1:$(cat "$state/gateway.port")/healthz" >/dev/null 2>&1; then
    # §3: jamás reutilizar en silencio una instancia con otra configuración.
    local fp_old=""
    if [[ -f "$state/gateway-config.json" ]]; then
      fp_old="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("fingerprint",""))' "$state/gateway-config.json" 2>/dev/null || true)"
    fi
    if [[ "$fp_old" == "$fp_now" && -n "$fp_old" ]]; then
      info "gateway ya en marcha con la MISMA configuración (puerto $(cat "$state/gateway.port"), huella ${fp_now:0:12}…)"; return 0
    fi
    if [[ -z "$fp_old" ]]; then
      err "gateway en marcha SIN huella de configuración registrada (arranque anterior a esta comprobación o manual): no se puede garantizar que sea la configuración solicitada; deténlo y rearráncalo: factory-claude gateway stop && factory-claude gateway start"
    fi
    err "gateway en marcha con OTRA configuración (guardada ${fp_old:0:12}… ≠ solicitada ${fp_now:0:12}…): no se reutiliza en silencio; deténlo y rearranca: factory-claude gateway stop && factory-claude gateway start"
  fi
  local tok; tok="$(ensure_token "$state")"
  FACTORY_GATEWAY_TOKEN="$tok" nohup bash "$REPO_ROOT/scripts/run-factory-gateway.sh" "$state" >"$state/gateway.log" 2>&1 &
  echo $! > "$state/gateway.pid"
  for _ in $(seq 1 50); do
    if grep -q '"port"' "$state/gateway.log" 2>/dev/null; then
      local port; port="$(grep -o '"port":[0-9]*' "$state/gateway.log" | head -1 | cut -d: -f2)"
      if [[ -n "$port" ]] && curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then
        printf '%s' "$port" > "$state/gateway.port"
        gw_write_fingerprint "$state" "$fp_now"
        info "gateway en marcha: http://127.0.0.1:$port (log: $state/gateway.log)"
        curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz"; echo
        return 0
      fi
    fi
    sleep 0.2
  done
  err "el gateway no respondió a healthz; revisa $state/gateway.log"
}

cmd_gateway_stop() {
  local state="${1:-$STATE_DEFAULT}"
  if [[ -f "$state/gateway.pid" ]]; then
    local pid; pid="$(cat "$state/gateway.pid")"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 25); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
    kill -9 "$pid" 2>/dev/null || true
    rm -f "$state/gateway.pid" "$state/gateway.port" "$state/gateway-config.json"
    info "gateway detenido (pid $pid)."
  else
    info "gateway no estaba en marcha (sin pidfile)."
  fi
}

cmd_start() {
  local project="${1:-$PWD}" state="${FACTORY_NATIVE_STATE_DIR:-$STATE_DEFAULT}"
  [[ -d "$project" ]] || err "proyecto inexistente: $project"
  [[ -f "$(db_path "$state")" ]] || cmd_init "$state"
  cmd_gateway_start "$state" >/dev/null
  local port; port="$(cat "$state/gateway.port")"
  if [[ -n "${FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL:-}" ]]; then
    echo "AVISO: se retira FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL heredada; el perfil operativo exige sandbox bwrap." >&2
    unset FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL
  fi
  export FACTORY_NATIVE_STATE_DIR="$state"
  export FACTORY_STATE_DIR="$state"
  export FACTORY_NATIVE_CLAUDE_REAL=1
  # Misión final §8.5: sandbox bwrap EXPLÍCITO por defecto en la ruta real
  # (documentado como obligatorio; jamais heredado en silencio a "off").
  export FACTORY_SANDBOX_BWRAP="${FACTORY_SANDBOX_BWRAP:-1}"
  export FACTORY_NATIVE_CLAUDE_GATEWAY_URL="http://127.0.0.1:$port"
  export FACTORY_NATIVE_CLAUDE_BUDGET_TOKENS="${FACTORY_CLAUDE_BUDGET_TOKENS:-200000}"
  # Auto-activación de primer uso (§5): si el proyecto jamás tuvo fila de
  # activación, `start` (gesto expreso del operador) lo activa con el perfil
  # FACTORY_ACTIVATION_PROFILE (def. economic: perfil predeterminado del propietario). Si fue DESACTIVADO antes, se
  # respeta la desactivación: reactivar es un gesto separado (activate).
  local _ast; _ast="$(FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" status --project "$project" 2>/dev/null || true)"
  if [[ "$(printf '%s' "$_ast" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("none" if d.get("activation") is None else ("active" if d.get("activated") else "inactive_declared"))' 2>/dev/null || echo none)" == "none" ]]; then
    local _prof="${FACTORY_ACTIVATION_PROFILE:-economic}"
    FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" activate --project "$project" --profile "$_prof" >/dev/null \
      && info "proyecto activado por primera vez (perfil $_prof)" || info "AVISO: no se pudo auto-activar; usa factory-claude activate"
  elif [[ "$(printf '%s' "$_ast" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("1" if d.get("activated") else "0")' 2>/dev/null || echo 0)" != "1" ]]; then
    info "AVISO: el proyecto está DESACTIVADO (decisión previa conservada); la fábrica no regirá esta sesión salvo orden "/factory:activate"."
  fi
  cd "$project"
  # Coordinador autorizado DISPONIBLE (§5): Go (si su cuota/sondeo responde)
  # → OpenRouter Ember Free → LM Studio local. La elección usa --settings
  # por proceso (la configuración global no se toca) y queda anunciada. Sin
  # migración de sesión activa: si el coordinador elegido difiere del de una
  # sesión previa, el contexto se recupera por SessionStart en la sesión nueva.
  pick_coordinator_settings "$state"
  # Nunca cargar dos copias del plugin: si está instalado oficialmente, la
  # sesión lo usa a él (sin --plugin-dir); si no, se inyecta el artefacto.
  if [[ "${FACTORY_CLAUDE_USE_INSTALLED:-}" == "1" ]] || plugin_is_installed; then
    exec claude --settings "$COORD_FILE"
  else
    exec claude --plugin-dir "$DIST/factory" --settings "$COORD_FILE"
  fi
}

cmd_config() {
  local state="${1:-$STATE_DEFAULT}"
  info "stateDir: $state"
  info "plugin: $DIST/factory"
  info "gateway: $( [[ -f "$state/gateway.port" ]] && echo "puerto $(cat "$state/gateway.port")" || echo detenido )"
  info "gate real (este entorno): ${FACTORY_NATIVE_CLAUDE_REAL:-0}"
  info "allow-unsandboxed heredada: $( [[ -n "${FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL:-}" ]] && echo SÍ\(será retirada por start\) || echo no )"
  if [[ -f "$(db_path "$state")" ]]; then
    python3 "$REPO_ROOT/native/models.py" quota-view --state-dir "$state" 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print("proveedores:",[(p["providerId"],p["enabled"]) for p in d.get("providers",[])]); print("modelos:",[(m["providerId"]+"/"+m["modelId"],m["status"]) for m in d.get("models",[])])' || info "(registro FAMR vacío o ilegible)"
  fi
}

cmd_recover() {
  local state="${1:-$STATE_DEFAULT}"
  [[ -f "$(db_path "$state")" ]] || err "estado no inicializado en $state"
  rpc_once ledger.mjs recover_state '{}' "$state" | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["result"]["content"][0]["text"][:600])'
  info "OK: recuperación de arranque ejecutada (las ejecuciones interrumpidas quedan marcadas; revísalas con /factory:resume)."
}

cmd_activate() {
  local project="$PWD" profile="economic"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --profile=*) profile="${1#--profile=}"; shift ;;
      --profile) [[ $# -ge 2 ]] || err "--profile necesita valor"; profile="$2"; shift 2 ;;
      --*) err "opción desconocida: $1 (usa --profile=economic|balanced|premium|custom (quality = alias de premium))" ;;
      *) project="$1"; shift ;;
    esac
  done
  local state="${FACTORY_NATIVE_STATE_DIR:-$STATE_DEFAULT}"
  [[ -f "$(db_path "$state")" ]] || cmd_init "$state" >/dev/null
  FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" activate --project "$project" --profile "$profile"
}
cmd_deactivate() {
  local project="${1:-$PWD}" state="${FACTORY_NATIVE_STATE_DIR:-$STATE_DEFAULT}"
  [[ -f "$(db_path "$state")" ]] || err "estado no inicializado en $state (factory-claude init)"
  FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" deactivate --project "$project"
}
cmd_project_status() {
  local project="${1:-$PWD}" state="${FACTORY_NATIVE_STATE_DIR:-$STATE_DEFAULT}"
  [[ -f "$(db_path "$state")" ]] || { info "sin estado en $state: ejecuta factory-claude init (proyecto NO activado)"; return 0; }
  FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" status --project "$project"
}
cmd_install() {
  bash "$REPO_ROOT/scripts/install-factory.sh" "$@"
}
cmd_update() {
  [[ -d "$DIST/factory" ]] || err "no existe $DIST/factory; construye primero (python3 native/build.py)."
  local bk="$BACKUPS_DIR/pre-update-$(date +%Y%m%d%H%M%S)"
  mkdir -p "$bk"; mv "$DIST" "$bk/factory-dist"
  info "artefacto anterior preservado en $bk/factory-dist"
  python3 "$REPO_ROOT/native/build.py"
  claude plugin validate "$DIST/factory" --strict
  claude plugin validate "$DIST" --strict
  info "OK: artefacto reconstruido y validado. Si usas marketplace instalado: claude plugin marketplace update factory-local && claude plugin update factory@factory-local"
}

cmd_rollback() {
  local latest; latest="$(ls -td "$BACKUPS_DIR"/*/factory-dist 2>/dev/null | head -1 || true)"
  [[ -n "$latest" && -d "$latest" ]] || err "sin respaldos en $BACKUPS_DIR"
  local bk="$BACKUPS_DIR/pre-rollback-$(date +%Y%m%d%H%M%S)"
  mkdir -p "$bk"
  if [[ -d "$DIST" ]]; then mv "$DIST" "$bk/factory-dist"; info "artefacto actual preservado en $bk/factory-dist"; fi
  mv "$latest" "$DIST"
  claude plugin validate "$DIST/factory" --strict
  info "OK: rollback a $latest (validado). Respaldo de lo anterior en $bk/factory-dist."
}

main() {
  local cmd="${1:-doctor}"; shift || true
  case "$cmd" in
    init) cmd_init "${1:-}" ;;
    doctor) cmd_doctor "${1:-}" ;;
    gateway)
      case "${1:-status}" in
        start) cmd_gateway_start "${2:-}" ;;
        stop) cmd_gateway_stop "${2:-}" ;;
        status) cmd_doctor "${2:-}" ;;
        *) err "uso: factory-claude gateway start|stop|status [STATE_DIR]" ;;
      esac ;;
    start) cmd_start "${1:-}" ;;
    coordinator) cmd_coordinator "$@" ;;
    config) cmd_config "${1:-}" ;;
    recover) cmd_recover "${1:-}" ;;
    update) cmd_update ;;
    rollback) cmd_rollback ;;
    install) cmd_install "$@" ;;
    activate) cmd_activate "$@" ;;
    deactivate) cmd_deactivate "$@" ;;
    project-status) cmd_project_status "$@" ;;
    -h|--help|help) sed -n '2,20p' "$REAL_SCRIPT" ;;
    *) err "comando desconocido: $cmd (usa --help)" ;;
  esac
}
main "$@"
