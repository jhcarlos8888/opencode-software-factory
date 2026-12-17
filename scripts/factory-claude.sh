#!/usr/bin/env bash
# factory-claude — launcher operativo de Software Factory (Misión III §4).
# Unifica estado nativo (FACTORY_NATIVE_STATE_DIR), gateway FAMR y Claude Code
# con el plugin, sin decenas de variables manuales ni secretos en el repo.
#
#   factory-claude init [STATE_DIR]      inicializa el estado nativo canónico
#   factory-claude doctor [STATE_DIR]    identidad del estado + salud MCP/gateway
#   factory-claude gateway start|stop|status [STATE_DIR]
#   factory-claude start [PROYECTO] [--mode subscription|free|local|inherit]      gateway + Claude Code con el plugin
#   factory-claude coordinator [lmstudio] [PROYECTO] [-- args]
#                                        Claude Code con el coordinador en LM Studio local
#                                        (settings por proceso; config. global intacta)
#   factory-claude models health|refresh|list   observaciones de catálogos, sin inferencia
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
session_mode_validate() {
  case "${FACTORY_SESSION_MODE-inherit}" in
    inherit|subscription|free|local) ;;
    *) err "modalidad inválida (subscription|free|local|inherit)" ;;
  esac
  export FACTORY_SESSION_MODE="${FACTORY_SESSION_MODE-inherit}"
}
strict_go_coordinator_eligible() {
  local state="$1" model="${FACTORY_COORDINATOR_GO_MODEL:-deepseek-v4.1-flash}"
  [[ "${FACTORY_COORDINATOR_GO_URL:-https://opencode.ai/inference/go/anthropic}" == "https://opencode.ai/inference/go/anthropic" ]] || return 1
  node --input-type=module - "$DIST/factory/runtime/router-select.mjs" "$state/control-center/control-center.sqlite" "$model" <<'NODE'
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
try {
 const {evaluateEligibility}=await import(pathToFileURL(process.argv[2]).href);
 const db=new DatabaseSync(process.argv[3],{readOnly:true});
 const providers=new Map(db.prepare("SELECT * FROM router_providers").all().map(p=>[p.provider_id,p]));
 const model=db.prepare("SELECT * FROM router_models WHERE exact_id=?").get("opencode-go-claude/"+process.argv[4]);
 const at=new Date().toISOString();
 const cooldowns=new Set(db.prepare("SELECT provider_id FROM router_provider_cooldowns WHERE cooldown_until>?").all(at).map(r=>r.provider_id));
 const result=model&&model.cost_class==="subscription"&&evaluateEligibility(model,{providers,providerCooldowns:cooldowns,at,harness:"claude",privacyRequired:"cloud",requiredCapabilities:{tools:true},policy:"subscription-only",anchorProvider:"opencode-go-claude",dataClassification:"public"});
 db.close();process.exit(result&&result.ok?0:1);
} catch {process.exit(1);}
NODE
}
strict_local_coordinator() {
  local state="$1" base="${FACTORY_COORDINATOR_LMSTUDIO_URL:-http://127.0.0.1:1234}" model="${FACTORY_COORDINATOR_LMSTUDIO_MODEL:-qwen3-coder-30b-a3b-instruct-q4km-autoround}"
  [[ "$base" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "Coordinador local: se exige HTTP loopback literal" >&2; return 1; }
  local listing
  listing="$(curl --noproxy '*' -fsS --max-time 5 "$base/v1/models")" || return 1
  printf '%s' "$listing" | python3 -c 'import json,sys
try: ok=any(isinstance(m,dict) and m.get("id")==sys.argv[1] for m in json.load(sys.stdin)["data"])
except Exception: ok=False
sys.exit(0 if ok else 1)' "$model" || { echo "Modelo local exacto ausente: $model" >&2; return 1; }
  COORD_FILE="$(mktemp "$state/coordinator-local.XXXXXX.json")"; COORD_KIND="lmstudio"; COORD_TEMP="$COORD_FILE"
  write_coordinator_settings "$COORD_FILE" "$base" "$model" "lmstudio-local"
  info "coordinador local: $model (modalidad $FACTORY_SESSION_MODE; catálogo exacto)"
}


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

probe_cache_read() { # $1=file → ok|ko|"" (solo caché fresca)
  local cache="$1" ttl="${FACTORY_COORDINATOR_PROBE_TTL:-3600}"
  [[ -f "$cache" ]] || return 0
  FACTORY_PROBE_FILE="$cache" FACTORY_PROBE_TTL="$ttl" python3 -c 'import json,os,time
try:
    d=json.load(open(os.environ["FACTORY_PROBE_FILE"]))
    print(("ok" if d.get("ok") else "ko") if time.time()-float(d.get("checkedAt",0))<int(os.environ["FACTORY_PROBE_TTL"]) else "")
except Exception: print("")' 2>/dev/null || true
}

probe_cache_write() { # $1=file $2=ok:true|false $3=http $4=nota $5=kind
  FACTORY_PROBE_FILE="$1" FACTORY_PROBE_OK="$2" FACTORY_PROBE_CODE="${3:-}" FACTORY_PROBE_NOTE="${4:-}" FACTORY_PROBE_KIND="${5:-}" python3 -c 'import json,os,time; json.dump({"checkedAt":time.time(),"ok":os.environ["FACTORY_PROBE_OK"]=="true","http":os.environ.get("FACTORY_PROBE_CODE",""),"note":os.environ.get("FACTORY_PROBE_NOTE",""),"kind":os.environ.get("FACTORY_PROBE_KIND","")},open(os.environ["FACTORY_PROBE_FILE"],"w"),indent=2)' 2>/dev/null || true
}

coordinator_go_quota_exhausted() { # $1=state → 0 si hay EVIDENCIA VIGENTE de cuota Go agotada (aceptación §1)
  # Fuentes (sin inferencia): (1) archivo de evidencia que escribe un sondeo
  # de inferencia autorizado con HTTP 429 (vigencia FACTORY_COORDINATOR_GO_QUOTA_EVIDENCE_TTL, def. 12h);
  # (2) cooldowns vigentes del registro para opencode-go-claude/opencode-go.
  # Un catálogo OK jamás limpia la evidencia: solo otro sondeo de inferencia
  # exitoso (opt-in expreso) o su expiración.
  local state="$1" ev="$state/coordinator-quota-go.json" ttl="${FACTORY_COORDINATOR_GO_QUOTA_EVIDENCE_TTL:-43200}"
  if [[ -f "$ev" ]]; then
    if [[ "$(FACTORY_PROBE_FILE="$ev" FACTORY_PROBE_TTL="$ttl" python3 -c 'import json,os,time
try:
    d=json.load(open(os.environ["FACTORY_PROBE_FILE"]))
    print("vigente" if str(d.get("http"))=="429" and time.time()-float(d.get("checkedAt",0))<int(os.environ["FACTORY_PROBE_TTL"]) else "")
except Exception: print("")' 2>/dev/null)" == "vigente" ]]; then
      return 0
    fi
  fi
  local db="$state/control-center/control-center.sqlite"
  if [[ -f "$db" ]]; then
    local n=""
    n="$(FACTORY_GW_DB="$db" python3 -c 'import sqlite3,os,datetime
try:
    c=sqlite3.connect("file:%s?mode=ro"%os.environ["FACTORY_GW_DB"],uri=True)
    now=datetime.datetime.now(datetime.timezone.utc).isoformat()
    r=c.execute("SELECT COUNT(*) FROM router_provider_cooldowns WHERE provider_id IN ('\''opencode-go-claude'\'','\''opencode-go'\'') AND cooldown_until>?",(now,)).fetchone()
    print(r[0] if r else 0); c.close()
except Exception: print(0)' 2>/dev/null || echo 0)"
    [[ "$n" != "0" && -n "$n" ]] && return 0
  fi
  return 1
}

coordinator_probe_go() { # $1=state → ok|ko. Aceptación §1: catálogo ≠ cuota.
  # Por defecto SOLO catálogo (GET /v1/models, sin inferencia ni consumo): un
  # 200 prueba que el modelo está LISTADO, no que quede cuota. Si existe
  # evidencia vigente de agotamiento (429 de un sondeo autorizado o cooldown
  # del registro), Go NO se selecciona aunque el catálogo responda. La
  # inferencia de 1 token sigue solo tras FACTORY_COORDINATOR_PROBE_INFERENCE=1:
  # su 200 verifica cuota-estado al instante (y limpia la evidencia); su 429
  # escribe evidencia vigente. Caché de catálogo 1h sin secretos; la evidencia
  # de cuota se evalúa SIEMPRE antes que la caché de catálogo.
  local state="$1" cache="$state/coordinator-probe-go.json" cached=""
  local model="${FACTORY_COORDINATOR_GO_MODEL:-deepseek-v4.1-flash}"
  [[ "$model" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo ko; return 0; }
  if [[ "$model" != "deepseek-v4.1-flash" ]]; then
    cache="$state/coordinator-probe-go-$(printf '%s' "$model" | sha256sum | cut -c1-20).json"
  fi
  COORD_GO_NOTE="catalogo-ok-cuota-no-verificada"
  if coordinator_go_quota_exhausted "$state"; then
    COORD_GO_NOTE="cuota-agotada-evidencia-vigente"
    probe_cache_write "$cache" false "429-evidence" "cuota-agotada-evidencia-vigente" "go-deepseek-flash"
    echo ko; return 0
  fi
  cached="$(probe_cache_read "$cache")"
  if [[ -n "$cached" ]]; then
    if [[ "$cached" == "ok" ]]; then
      COORD_GO_NOTE="$(FACTORY_PROBE_FILE="$cache" python3 -c 'import json,os
try: print(json.load(open(os.environ["FACTORY_PROBE_FILE"])).get("note") or "catalogo-ok-cuota-no-verificada")
except Exception: print("catalogo-ok-cuota-no-verificada")' 2>/dev/null || echo "catalogo-ok-cuota-no-verificada")"
    fi
    echo "$cached"; return 0
  fi
  local base="${FACTORY_COORDINATOR_GO_URL:-https://opencode.ai/inference/go/anthropic}" tok="" code="" ok=false note="catalogo-ok-cuota-no-verificada"
  tok="$(coordinator_go_token)"
  local bodyf=""
  if [[ -n "$tok" ]] && command -v curl >/dev/null 2>&1; then
    bodyf="$(mktemp "$state/.go-models.XXXXXX.json" 2>/dev/null || echo "$state/.go-models.json")"
    code="$(curl -s -o "$bodyf" -w '%{http_code}' -m 15 -A "Claude-Code/1.0" -H "Authorization: Bearer $tok" -H "anthropic-version: 2023-06-01" "${base%/}/v1/models" 2>/dev/null || true)"
    if [[ "$code" == "200" ]] && FACTORY_PROBE_BODY="$bodyf" FACTORY_PROBE_MODEL="$model" python3 -c 'import json,os,sys
try:
    data=json.load(open(os.environ["FACTORY_PROBE_BODY"])).get("data",[])
    ok=isinstance(data,list) and any(isinstance(x,dict) and x.get("id")==os.environ["FACTORY_PROBE_MODEL"] for x in data)
except Exception: ok=False
sys.exit(0 if ok else 1)' 2>/dev/null; then ok=true; fi
    if $ok && [[ "${FACTORY_COORDINATOR_PROBE_INFERENCE:-}" == "1" ]]; then
      local icode payload
      payload="$(FACTORY_PROBE_MODEL="$model" python3 -c 'import json,os; print(json.dumps({"model":os.environ["FACTORY_PROBE_MODEL"],"max_tokens":1,"messages":[{"role":"user","content":"ok"}]}))')"
      icode="$(curl -s -o /dev/null -w '%{http_code}' -m 15 -A "Claude-Code/1.0" -H "Authorization: Bearer $tok" -H "anthropic-version: 2023-06-01" -H "x-opencode-session: factory-coordinator" -H "content-type: application/json" -d "$payload" "${base%/}/v1/messages" 2>/dev/null || true)"
      if [[ "$icode" == "200" ]]; then
        note="catalogo+inferencia-1tok-ok-cuota-verificada-al-instante"
        rm -f "$state/coordinator-quota-go.json"
      elif [[ "$icode" == "429" ]]; then
        ok=false; note="cuota-agotada-evidencia-vigente"
        probe_cache_write "$state/coordinator-quota-go.json" false "429" "quota-exhausted-inference-probe" "go-deepseek-flash"
      else
        ok=false; note="catalogo-ok-inferencia-ko"
      fi
      code="$code/$icode"
    fi
  fi
  [[ -n "$bodyf" ]] && rm -f "$bodyf"
  unset tok
  $ok || { [[ "$note" == "catalogo-ok-cuota-no-verificada" ]] && note="catalogo-ko"; }
  COORD_GO_NOTE="$note"
  probe_cache_write "$cache" "$ok" "${code:-}" "$note" "go-deepseek-flash"
  if $ok; then echo ok; else echo ko; fi
}

coordinator_probe_openrouter() { # $1=state → ok|ko. Catálogo público sin clave ni inferencia:
  # exige HTTP 200 y precio 0/0 declarado del modelo gratuito.
  local state="$1" cache="$state/coordinator-probe-openrouter.json" cached=""
  local model="${FACTORY_COORDINATOR_OPENROUTER_MODEL:-meta/muse-ember-1.1:free}"
  # Explicit choice by the operator, not a guess from a similar model name.
  [[ "$model" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9][a-zA-Z0-9._-]*:free$ ]] || { echo ko; return 0; }
  if [[ "$model" != "meta/muse-ember-1.1:free" ]]; then
    cache="$state/coordinator-probe-openrouter-$(printf '%s' "$model" | sha256sum | cut -c1-20).json"
  fi
  # A newer public observation must supersede a cached positive probe.
  local health_veto
  health_veto="$(python3 - "$state" "$model" <<'PYHEALTH'
import pathlib,json,sys,time
try:
    p=pathlib.Path(sys.argv[1])/"model-catalog-health.json"
    if p.is_symlink() or p.stat().st_mode & 0o077 or p.stat().st_size>2000000: raise ValueError()
    d=json.loads(p.read_text())
    if d.get("version")!=1: raise ValueError()
    src=d["sources"]["public:openrouter"]; ts=src["checkedAt"]; models=src["models"]
    if isinstance(models,dict) and models and 0<=time.time()-ts<=21600:
        item=models.get("openrouter/"+sys.argv[2])
        if item is None or item.get("price")=="nonzero-text": print("ko")
except Exception: pass
PYHEALTH
)"
  [[ "$health_veto" != "ko" ]] || { echo ko; return 0; }
  cached="$(probe_cache_read "$cache")"
  [[ -n "$cached" ]] && { echo "$cached"; return 0; }
  local base="${FACTORY_COORDINATOR_OPENROUTER_URL:-https://openrouter.ai/api/v1}" code="" ok=false note="catalogo-ko"
  if command -v curl >/dev/null 2>&1; then
    local bodyf; bodyf="$(mktemp "$state/.or-models.XXXXXX.json" 2>/dev/null || echo "$state/.or-models.json")"
    code="$(curl -s -o "$bodyf" -w '%{http_code}' -m 15 "${base%/}/models" 2>/dev/null || true)"
    if [[ "$code" == "200" ]] && FACTORY_PROBE_BODY="$bodyf" FACTORY_PROBE_MODEL="$model" python3 -c 'import json,os,sys
try:
    d=json.load(open(os.environ["FACTORY_PROBE_BODY"]))
    data=d.get("data")
    if isinstance(data,list): data=next((x for x in data if isinstance(x,dict) and x.get("id")==os.environ["FACTORY_PROBE_MODEL"]),None)
    p=data.get("pricing",{}) if isinstance(data,dict) and data.get("id")==os.environ["FACTORY_PROBE_MODEL"] else {}
    from decimal import Decimal
    ok=Decimal(str(p["prompt"]))==0 and Decimal(str(p["completion"]))==0
except Exception: ok=False
sys.exit(0 if ok else 1)' 2>/dev/null; then ok=true; note="catalogo-gratuito-verificado"; fi
    rm -f "$bodyf"
  fi
  probe_cache_write "$cache" "$ok" "${code:-}" "$note" "openrouter-ember-free"
  if $ok; then echo ok; else echo ko; fi
}

coordinator_probe_lmstudio() { # $1=state → ok|ko. Catálogo local sin inferencia.
  local state="$1" cache="$state/coordinator-probe-lmstudio.json" cached=""
  cached="$(probe_cache_read "$cache")"
  [[ -n "$cached" ]] && { echo "$cached"; return 0; }
  local base="${FACTORY_COORDINATOR_LMSTUDIO_URL:-http://127.0.0.1:1234}" model="${FACTORY_COORDINATOR_LMSTUDIO_MODEL:-qwen3-coder-30b-a3b-instruct-q4km-autoround}" code="" ok=false note="catalogo-ko"
  if command -v curl >/dev/null 2>&1; then
    local bodyf; bodyf="$(mktemp "$state/.lm-models.XXXXXX.json" 2>/dev/null || echo "$state/.lm-models.json")"
    code="$(curl -s -o "$bodyf" -w '%{http_code}' -m 15 "${base%/}/v1/models" 2>/dev/null || true)"
    if [[ "$code" == "200" ]]; then
      if grep -q "$model" "$bodyf" 2>/dev/null; then ok=true; note="catalogo-modelo-configurado";
      elif grep -q '"id"' "$bodyf" 2>/dev/null; then ok=true; note="catalogo-modelo-generico"; fi
    fi
    rm -f "$bodyf"
  fi
  probe_cache_write "$cache" "$ok" "${code:-}" "$note" "lmstudio"
  if $ok; then echo ok; else echo ko; fi
}

coordinator_diagnostic() { # $1=state: diagnóstico por ruta SIN secretos (caché de sondeos)
  local state="$1" f=""
  info "sin coordinador disponible: ninguna ruta superó su comprobación sin inferencia."
  for f in "$state/coordinator-probe-go.json" "$state/coordinator-probe-openrouter.json" "$state/coordinator-probe-lmstudio.json"; do
    if [[ -f "$f" ]]; then
      FACTORY_PROBE_FILE="$f" python3 -c 'import json,os
try:
    d=json.load(open(os.environ["FACTORY_PROBE_FILE"]))
    print("  - %s: http=%s nota=%s" % (d.get("kind","?"), d.get("http",""), d.get("note","")))
except Exception: pass' 2>/dev/null || true
    fi
  done
  info "acciones: Go → verifica cuota/sesión (o FACTORY_COORDINATOR_PROBE_INFERENCE=1 para sondeo con inferencia autorizada); OpenRouter → define OPENROUTER_API_KEY (solo entorno/secrets del operador); LM Studio → ábrelo, carga el modelo y arranca el servidor local. Para omitir sondeos: FACTORY_COORDINATOR_SKIP_PROBE=1."
}

coordinator_or_key() { # clave SOLO en memoria del proceso; jamás se imprime ni persiste (salvo el archivo temporal 0600 de la sesión OpenRouter, §3)
  local k="${OPENROUTER_API_KEY:-}"
  if [[ -z "$k" && -f "$HOME/.config/software-factory/secrets/providers.env" ]] && grep -q '^OPENROUTER_API_KEY=' "$HOME/.config/software-factory/secrets/providers.env" 2>/dev/null; then
    k="$(sed -n 's/^OPENROUTER_API_KEY=//p' "$HOME/.config/software-factory/secrets/providers.env" | head -n 1)"
  fi
  printf '%s' "$k"
}

pick_coordinator_settings() { # $1=state → COORD_FILE/COORD_KIND/COORD_TEMP; retorno 1 = sin ruta (diagnóstico ya impreso)
  # Orden §5: Go → OpenRouter gratuito elegido por el operador → LM Studio. §3: disponibilidad por
  # catálogo (sin inferencia salvo opt-in expreso); OpenRouter usa archivo
  # --settings temporal 0600 con SOLO la clave OpenRouter (borrado al terminar
  # la sesión vía run_claude_session) porque el env de ~/.claude/settings.json
  # del operador tiene precedencia sobre el entorno del shell y jamás debe
  # enviarse la credencial Go a OpenRouter (ni viceversa).
  local state="$1"
  COORD_FILE=""; COORD_KIND=""; COORD_TEMP=""
  mkdir -p "$state"
  session_mode_validate
  if [[ "$FACTORY_SESSION_MODE" != "inherit" ]]; then
    if [[ "$FACTORY_SESSION_MODE" == "subscription" && "${FACTORY_COORDINATOR_SKIP_GO:-0}" != "1" ]] && strict_go_coordinator_eligible "$state" && [[ "$(FACTORY_COORDINATOR_PROBE_INFERENCE=0 coordinator_probe_go "$state")" == "ok" ]]; then
      COORD_FILE="$(mktemp "$state/coordinator-go.XXXXXX.json")"; COORD_KIND="go-deepseek-flash"; COORD_TEMP="$COORD_FILE"
      write_coordinator_settings "$COORD_FILE" "https://opencode.ai/inference/go/anthropic" "${FACTORY_COORDINATOR_GO_MODEL:-deepseek-v4.1-flash}" ""
      info "coordinador Go: registro elegible; cuota restante no garantizada"
      return 0
    fi
    strict_local_coordinator "$state"
    return $?
  fi
  local skip=0; [[ "${FACTORY_COORDINATOR_SKIP_PROBE:-}" == "1" ]] && skip=1
  if [[ "${FACTORY_COORDINATOR_SKIP_GO:-0}" != "1" ]] && [[ $skip == 1 || "$(coordinator_probe_go "$state")" == "ok" ]]; then
    COORD_FILE="$state/coordinator-go-settings.json"; COORD_KIND="go-deepseek-flash"
    write_coordinator_settings "$COORD_FILE" "${FACTORY_COORDINATOR_GO_URL:-https://opencode.ai/inference/go/anthropic}" "${FACTORY_COORDINATOR_GO_MODEL:-deepseek-v4.1-flash}" ""
    info "coordinador: OpenCode Go ${FACTORY_COORDINATOR_GO_MODEL:-DeepSeek V4.1 Flash} (estado: ${COORD_GO_NOTE:-catalogo-ok-cuota-no-verificada}; el catálogo NO prueba cuota restante y sin evidencia vigente de agotamiento se selecciona; la credencial se hereda de tu sesión de Claude Code: el archivo NO lleva clave). Capas separadas: el coordinador no cambia asignaciones de especialistas."
    return 0
  fi
  local _orkey=""; _orkey="$(coordinator_or_key)"
  if [[ -n "$_orkey" ]] && { [[ $skip == 1 && -z "${FACTORY_COORDINATOR_OPENROUTER_MODEL:-}" ]] || [[ "$(coordinator_probe_openrouter "$state")" == "ok" ]]; }; then
    local tmpf; tmpf="$(mktemp "$state/coordinator-openrouter.XXXXXX.json")"
    COORD_FILE="$tmpf"; COORD_KIND="openrouter-ember-free"; COORD_TEMP="$tmpf"
    write_coordinator_settings "$COORD_FILE" "https://openrouter.ai/api" "${FACTORY_COORDINATOR_OPENROUTER_MODEL:-meta/muse-ember-1.1:free}" "$_orkey"
    unset _orkey
    info "coordinador: OpenRouter ${FACTORY_COORDINATOR_OPENROUTER_MODEL:-Muse Ember Free} (precio de texto cero declarado por catálogo; SOLO la clave OpenRouter viaja en el --settings temporal 0600 de esta sesión, borrado al terminar; jamás la credencial global). Capas separadas: el coordinador no cambia asignaciones de especialistas."
    return 0
  fi
  unset _orkey
  if [[ $skip == 1 || "$(coordinator_probe_lmstudio "$state")" == "ok" ]]; then
    COORD_FILE="$state/coordinator-lmstudio-settings.json"; COORD_KIND="lmstudio"
    write_coordinator_settings "$COORD_FILE" "${FACTORY_COORDINATOR_LMSTUDIO_URL:-http://127.0.0.1:1234}" "${FACTORY_COORDINATOR_LMSTUDIO_MODEL:-qwen3-coder-30b-a3b-instruct-q4km-autoround}" "lmstudio-local"
    info "coordinador: LM Studio local (Go sin catálogo utilizable y OpenRouter sin clave/catálogo gratuito en este entorno). Capas separadas: el coordinador no cambia asignaciones de especialistas."
    return 0
  fi
  coordinator_diagnostic "$state"
  return 1
}

run_claude_session() { # args de claude…: hijo (no exec) para limpiar COORD_TEMP siempre; propaga el código de salida
  local rc=0
  if [[ -n "${COORD_TEMP:-}" ]]; then
    trap 'rm -f "${COORD_TEMP:-}"' EXIT INT TERM
  fi
  claude "$@" || rc=$?
  if [[ -n "${COORD_TEMP:-}" ]]; then rm -f "$COORD_TEMP"; trap - EXIT INT TERM; fi
  return $rc
}

gw_derive_from_registry() { # $1=state → imprime "providers<TAB>models" desde el registro persistido
  # Solo proveedores gateway utilizables: enabled + connection_ref + harness claude,
  # con modelos en estado activo. Sin registro legible o sin filas: vacío (el
  # llamador conserva los defaults históricos). §4: start no debe depender de
  # que el operador recuerde variables manuales.
  FACTORY_GW_DB="$1/control-center/control-center.sqlite" python3 -c 'import sqlite3,os,sys
p=os.environ["FACTORY_GW_DB"]
try:
    c=sqlite3.connect("file:%s?mode=ro"%p,uri=True)
    provs=[r[0] for r in c.execute("SELECT provider_id FROM router_providers WHERE enabled=1 AND connection_ref IS NOT NULL AND harness='\''claude'\'' ORDER BY provider_id")]
    if provs:
        ph=",".join("?"*len(provs))
        models=[r[0] for r in c.execute("SELECT exact_id FROM router_models WHERE status IN ('\''active'\'','\''enabled'\'') AND provider_id IN (%s) ORDER BY provider_id, exact_id"%ph,provs)]
        if models: print("\t".join([",".join(provs),",".join(models)]))
    c.close()
except Exception: pass' 2>/dev/null || true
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
  if [[ "$mode" == "auto" || "$FACTORY_SESSION_MODE" != "inherit" ]]; then
    if [[ "$mode" == "lmstudio" ]]; then export FACTORY_SESSION_MODE=local; fi
    if ! pick_coordinator_settings "$state"; then
      err "coordinator auto: sin ruta disponible; no se inicia una sesión destinada a fallar (diagnóstico arriba; FACTORY_COORDINATOR_SKIP_PROBE=1 omite los sondeos bajo tu responsabilidad)."
    fi
    cd "$project"
    export FACTORY_NATIVE_STATE_DIR="$state" FACTORY_STATE_DIR="$state"
    local rc=0
    if [[ "${FACTORY_CLAUDE_USE_INSTALLED:-}" == "1" ]] || plugin_is_installed; then
      run_claude_session --settings "$COORD_FILE" "${extra_args[@]}" || rc=$?
    else
      run_claude_session --settings "$COORD_FILE" --plugin-dir "$DIST/factory" "${extra_args[@]}" || rc=$?
    fi
    exit "$rc"
  fi
  if [[ "${FACTORY_COORDINATOR_SKIP_PROBE:-}" != "1" ]] && [[ "$(coordinator_probe_lmstudio "$state")" != "ok" ]]; then
    coordinator_diagnostic "$state"
    err "coordinator lmstudio: LM Studio no responde en su catálogo; no se inicia una sesión destinada a fallar (arranca el servidor local o usa FACTORY_COORDINATOR_SKIP_PROBE=1 bajo tu responsabilidad)."
  fi
  local model="${FACTORY_COORDINATOR_LMSTUDIO_MODEL:-qwen3-coder-30b-a3b-instruct-q4km-autoround}"
  local base="${FACTORY_COORDINATOR_LMSTUDIO_URL:-http://127.0.0.1:1234}"
  local f="$state/coordinator-lmstudio-settings.json"
  write_coordinator_settings "$f" "$base" "$model" "lmstudio-local"
  info "coordinador LM Studio: $base (modelo $model) vía --settings por proceso ($f); la configuración global de Claude Code NO se toca."
  info "capas: este coordinador es SOLO el modelo de la sesión principal (y el heredado por subagentes nativos); las asignaciones de especialistas y las contingencias FAMR del gateway no cambian."
  cd "$project"
  export FACTORY_NATIVE_STATE_DIR="$state" FACTORY_STATE_DIR="$state"
  local rc=0
  if [[ "${FACTORY_CLAUDE_USE_INSTALLED:-}" == "1" ]] || plugin_is_installed; then
    run_claude_session --settings "$f" "${extra_args[@]}" || rc=$?
  else
    run_claude_session --settings "$f" --plugin-dir "$DIST/factory" "${extra_args[@]}" || rc=$?
  fi
  exit "$rc"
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
  if [[ -f "$(db_path "$state")" ]]; then
    python3 "$REPO_ROOT/native/models.py" catalog-health --state-dir "$state" --summary || info "AVISO: salud de catálogos no verificable"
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
  # Misión IV §4: contingencia LM Studio (local, preparada; servidor = app del operador).
  # Diagnóstico en 4 EJES INDEPENDIENTES (nunca mezclados):
  #   a) SERVIDOR:    probe HTTP a /v1/models (URL configurable para tests vía
  #                   FACTORY_DOCTOR_LMSTUDIO_URL; o derivada de
  #                   FACTORY_COORDINATOR_LMSTUDIO_URL; default 127.0.0.1:1234).
  #   b) PROVEEDOR:   fila router_providers provider_id='lmstudio' del registro FAMR.
  #   c) MODELOS:     filas router_models provider_id='lmstudio'
  #                   (cooldown_until se evalúa INDEPENDIENTEMENTE de status:
  #                   cooldown_until vigente o no interpretable ⇒ NO elegible
  #                   aunque status sea 'active'; cooldown vencido ⇒ bucket
  #                   propio 'cooldown (cooldown vencido)', nunca activo).
  #   d) HERRAMIENTAS: eligibility_json.toolsVerified===true por modelo.
  # Los errores de consulta al registro FAMR NUNCA se degradan a "deshabilitado":
  # se reportan con línea explícita de ERROR y el doctor termina con rc != 0.
  local DOCTOR_LMSTUDIO_RC=0
  local LM_STUDIO_URL="${FACTORY_DOCTOR_LMSTUDIO_URL:-}"
  if [[ -z "$LM_STUDIO_URL" && -n "${FACTORY_COORDINATOR_LMSTUDIO_URL:-}" ]]; then
    LM_STUDIO_URL="${FACTORY_COORDINATOR_LMSTUDIO_URL%/}/v1/models"
  fi
  LM_STUDIO_URL="${LM_STUDIO_URL:-http://127.0.0.1:1234/v1/models}"
  local LM_STUDIO_SERVER="inactivo"
  if curl -fsS --max-time 2 "$LM_STUDIO_URL" >/dev/null 2>&1; then
    LM_STUDIO_SERVER="activo"
  fi
  if [[ "$LM_STUDIO_SERVER" == "activo" ]]; then
    info "-- lmstudio: SERVIDOR: ACTIVO ($LM_STUDIO_URL)"
  else
    info "-- lmstudio: SERVIDOR: INACTIVO ($LM_STUDIO_URL). Contingencia preparada: abre LM Studio → carga el modelo GGUF → pestaña Local Server → Start Server (1234); luego verifique con este doctor."
  fi
  if [[ -f "$(db_path "$state")" ]]; then
    local LM_STUDIO_REG_RC=0 LM_STUDIO_REG_OUT=""
    LM_STUDIO_REG_OUT="$(python3 - "$state" <<'PYLMDOCTOR'
import sqlite3,sys,json,pathlib,datetime
state=pathlib.Path(sys.argv[1]); db=state/"control-center/control-center.sqlite"
try:
    c=sqlite3.connect(f"file:{db}?mode=ro",uri=True)
    tabs={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "router_providers" not in tabs and "router_models" not in tabs:
        # Registro FAMR nunca inicializado: proveedor no registrado, NO es error.
        print("-- lmstudio: PROVEEDOR: NO REGISTRADO (registro FAMR sin inicializar: no hay tablas router_*; habilítalo solo por canal humano, tras verificar servidor y herramientas)")
        print("-- lmstudio: MODELOS: NINGUNO (registro FAMR sin inicializar)")
        print("-- lmstudio: HERRAMIENTAS: sin modelos que evaluar (registro FAMR sin inicializar)")
        sys.exit(0)
    provs=c.execute("SELECT enabled,harness,kind,privacy,connection_ref FROM router_providers WHERE provider_id='lmstudio'").fetchall()
    if not provs:
        print("-- lmstudio: PROVEEDOR: NO REGISTRADO en router_providers (habilitación solo por canal humano, tras verificar servidor y herramientas)")
    else:
        en,ha,ki,pr,cr=provs[0]
        cref=cr if cr else "VACÍO (connection_ref nulo)"
        if en==1:
            print(f"-- lmstudio: PROVEEDOR: HABILITADO (router_providers enabled=1; harness={ha}; kind={ki}; privacy={pr}; connection_ref={cref})")
        else:
            print(f"-- lmstudio: PROVEEDOR: DESHABILITADO (router_providers enabled=0; harness={ha}; kind={ki}; privacy={pr}; connection_ref={cref})")
    models=c.execute("SELECT model_id,status,cooldown_until,eligibility_json FROM router_models WHERE provider_id='lmstudio'").fetchall()
    now=datetime.datetime.now(datetime.timezone.utc)
    def _ts(x):
        if not x: return None
        try:
            dt=datetime.datetime.fromisoformat(str(x).replace("Z","+00:00"))
            # Fecha naive (sin offset) ⇒ interpretar como UTC para poder
            # compararla con now (aware); con offset se respeta tal cual.
            # Sin esta normalización, la comparación naive/aware lanza
            # TypeError y el except global abortaría el doctor (rc 3) en vez
            # de aplicar el fail-closed previsto.
            if dt.tzinfo is None: dt=dt.replace(tzinfo=datetime.timezone.utc)
            return dt
        except ValueError: return None
    if not models:
        print("-- lmstudio: MODELOS: NINGUNO en router_models para provider_id='lmstudio' (sin modelo elegible)")
        print("-- lmstudio: HERRAMIENTAS: sin modelos que evaluar")
    else:
        det=[]; act=coo=dis=venc=0
        for mid,st,cdu,el in models:
            eff=(st or "").lower(); note=""
            cdt=_ts(cdu)
            if cdu and (cdt is None or cdt>now):
                # Cooldown VIGENTE, evaluado independientemente de status:
                # el modelo NO es elegible aunque status sea 'active'. Fecha
                # no interpretable ⇒ fail-closed (se considera vigente).
                if cdt is not None:
                    note=f" (cooldown vigente hasta {cdu})"
                else:
                    note=" (cooldown vigente: fecha no interpretable; fail-closed)"
                coo+=1
            elif cdt is not None:
                # Cooldown VENCIDO: solo informativo; la clasificación depende
                # de status (status='cooldown' vencido NUNCA se reporta como
                # 'inactive' ni como activo).
                note=" (cooldown vencido)"
                if eff=="cooldown": venc+=1
                elif eff=="active": act+=1
                elif eff=="disabled": dis+=1
            elif eff=="active":
                act+=1
            elif eff=="disabled":
                dis+=1
            elif eff=="cooldown":
                note=" (status=cooldown sin cooldown_until interpretable)"
            det.append(f"{mid}: {eff}{note}")
        # Prioridad: activo real > cooldown vigente > disabled > cooldown
        # vencido > sin modelos activos. 'cooldown vencido' va a su bucket
        # propio (venc), jamás a activo.
        if act: print(f"-- lmstudio: MODELOS: ELEGIBLE ({act} modelo(s) activo(s): {'; '.join(det)})")
        elif coo: print(f"-- lmstudio: MODELOS: NO ELEGIBLE (cooldown vigente: {'; '.join(det)})")
        elif dis: print(f"-- lmstudio: MODELOS: NO ELEGIBLE (status=disabled: {'; '.join(det)})")
        elif venc: print(f"-- lmstudio: MODELOS: NO ELEGIBLE (cooldown vencido: {'; '.join(det)})")
        else: print(f"-- lmstudio: MODELOS: NO ELEGIBLE (sin modelos activos: {'; '.join(det)})")
        # d) Herramientas: criterio eligibility_json.toolsVerified===true por modelo
        ver=nov=abs_=inv=0; tdet=[]
        for mid,st,cdu,el in models:
            if el is None or not str(el).strip():
                abs_+=1; tdet.append(f"{mid}: eligibility_json ausente/vacío"); continue
            try:
                e=json.loads(el)
            except ValueError:
                inv+=1; tdet.append(f"{mid}: eligibility_json JSON INVÁLIDO"); continue
            if not isinstance(e,dict):
                inv+=1; tdet.append(f"{mid}: eligibility_json no es un objeto JSON"); continue
            if e.get("toolsVerified") is True:
                ver+=1; tdet.append(f"{mid}: toolsVerified=true")
            elif "toolsVerified" in e:
                nov+=1; tdet.append(f"{mid}: toolsVerified={json.dumps(e.get('toolsVerified'))}")
            else:
                abs_+=1; tdet.append(f"{mid}: toolsVerified ausente")
        if ver: print(f"-- lmstudio: HERRAMIENTAS: VERIFICADAS (eligibility_json.toolsVerified=true; {'; '.join(tdet)})")
        elif inv: print(f"-- lmstudio: HERRAMIENTAS: JSON INVÁLIDO en eligibility_json ({'; '.join(tdet)}); no se puede afirmar verificación")
        elif nov: print(f"-- lmstudio: HERRAMIENTAS: NO VERIFICADAS (toolsVerified≠true: {'; '.join(tdet)}); habilitar requiere verificación humana")
        else: print(f"-- lmstudio: HERRAMIENTAS: toolsVerified AUSENTE en eligibility_json ({'; '.join(tdet)}); no se puede afirmar verificación")
    sys.exit(0)
except sqlite3.Error as e:
    print(f"-- lmstudio: ERROR de consulta al registro FAMR (sqlite: {e}); no se puede afirmar habilitación, elegibilidad ni verificación de herramientas")
    sys.exit(3)
except Exception as e:
    print(f"-- lmstudio: ERROR de consulta al registro FAMR ({type(e).__name__}: {e}); no se puede afirmar habilitación, elegibilidad ni verificación de herramientas")
    sys.exit(3)
PYLMDOCTOR
)" || LM_STUDIO_REG_RC=$?
    if [[ -n "$LM_STUDIO_REG_OUT" ]]; then
      printf '%s\n' "$LM_STUDIO_REG_OUT"
    fi
    if [[ "$LM_STUDIO_REG_RC" -ne 0 ]]; then
      # Propagación explícita: error de consulta NO equivale a deshabilitado.
      DOCTOR_LMSTUDIO_RC=3
      if [[ -z "$LM_STUDIO_REG_OUT" ]]; then
        info "-- lmstudio: ERROR de consulta al registro FAMR (el diagnóstico interno no produjo salida; rc=$LM_STUDIO_REG_RC)"
      fi
    fi
  fi
  if [[ "${FACTORY_NATIVE_CLAUDE_REAL:-}" == "1" ]]; then info "gate Claude real: ACTIVO en este entorno"; else info "gate Claude real: inactivo (la sesión 'start' lo activará solo para ese proceso)"; fi
  if [[ -n "${FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL:-}" ]]; then info "AVISO: FACTORY_NATIVE_CLAUDE_ALLOW_UNSANDBOXED_REAL está heredada; el perfil operativo la ignora/retira."; fi
  if [[ "$DOCTOR_LMSTUDIO_RC" -ne 0 ]]; then
    return "$DOCTOR_LMSTUDIO_RC"
  fi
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
  printf '%s|%s|%s|%s|%s' "$provs" "$models" "$lmup" "$orup" "${FACTORY_SESSION_MODE:-inherit}" | python3 -c 'import hashlib,sys;print(hashlib.sha256(sys.stdin.read().encode()).hexdigest())'
}
gw_write_fingerprint() { # $1=state $2=fingerprint
  local provs="${FACTORY_GATEWAY_PROVIDERS:-openrouter}"
  local models="${FACTORY_GATEWAY_MODELS:-$(gw_default_models "$provs")}"
  FACTORY_GW_FP="$2" FACTORY_GW_PROVS="$provs" FACTORY_GW_MODELS="$models" FACTORY_GW_FILE="$1/gateway-config.json" python3 -c 'import json,os,datetime; json.dump({"fingerprint":os.environ["FACTORY_GW_FP"],"providers":os.environ["FACTORY_GW_PROVS"],"models":os.environ["FACTORY_GW_MODELS"],"sessionMode":os.environ.get("FACTORY_SESSION_MODE","inherit"),"updatedAt":datetime.datetime.now(datetime.timezone.utc).isoformat()},open(os.environ["FACTORY_GW_FILE"],"w"),indent=2)'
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
  local project=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --mode) [[ $# -ge 2 ]] || err "falta valor de --mode"; export FACTORY_SESSION_MODE="$2"; shift 2 ;;
      --mode=*) export FACTORY_SESSION_MODE="${1#*=}"; shift ;;
      --*) err "opción start desconocida: $1" ;;
      *) [[ -z "$project" ]] || err "solo un proyecto"; project="$1"; shift ;;
    esac
  done
  session_mode_validate
  project="${project:-$PWD}"
  local state="${FACTORY_NATIVE_STATE_DIR:-$STATE_DEFAULT}"
  [[ -d "$project" ]] || err "proyecto inexistente: $project"
  [[ -f "$(db_path "$state")" ]] || cmd_init "$state"
  # §4 orden operativo: perfil → coordinador → proveedores/modelos del
  # gateway → gateway → activación → resumen → sesión. El coordinador se
  # resuelve PRIMERO: sin ruta disponible se muestra el diagnóstico y NO se
  # arranca gateway ni sesión destinada a fallar (§3).
  local _ast; _ast="$(FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" status --project "$project" 2>/dev/null || true)"
  local _prof_eff="sin-activar"
  if [[ -n "$_ast" ]]; then
    _prof_eff="$(printf '%s' "$_ast" | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin); a=d.get("activation") or {}
    print(a.get("profile") or ("desactivado" if d.get("activation") is not None else "sin-activar"))
except Exception: print("sin-activar")' 2>/dev/null || echo sin-activar)"
  fi
  python3 "$REPO_ROOT/native/models.py" catalog-health --state-dir "$state" --summary || info "AVISO: salud de catálogos no verificable"
  if ! pick_coordinator_settings "$state"; then
    err "start: sin coordinador disponible; no se inicia gateway ni sesión (diagnóstico arriba). Nada quedó en marcha por este intento."
  fi
  # §4: proveedores/modelos del gateway derivados del registro persistido
  # (enabled + connection_ref + harness claude + modelos activos), salvo que
  # el operador fije FACTORY_GATEWAY_PROVIDERS/MODELS expresamente (mandan).
  local _derived=""
  if [[ -z "${FACTORY_GATEWAY_PROVIDERS:-}" || -z "${FACTORY_GATEWAY_MODELS:-}" ]]; then
    _derived="$(gw_derive_from_registry "$state")"
  fi
  local _gw_provs="${FACTORY_GATEWAY_PROVIDERS:-openrouter}" _gw_models="${FACTORY_GATEWAY_MODELS:-}"
  if [[ -n "$_derived" ]]; then
    local _dprovs="${_derived%%$'\t'*}" _dmodels="${_derived#*$'\t'}"
    [[ -z "${FACTORY_GATEWAY_PROVIDERS:-}" ]] && _gw_provs="$_dprovs"
    [[ -z "${FACTORY_GATEWAY_MODELS:-}" ]] && _gw_models="$_dmodels"
  fi
  if [[ -n "${FACTORY_GATEWAY_PROVIDERS:-}" && -z "${FACTORY_GATEWAY_MODELS:-}" && -n "$_gw_models" ]]; then
    _gw_models="$(FACTORY_GW_MODELS="$_gw_models" FACTORY_GW_PROVS="$_gw_provs" python3 -c 'import os
provs=set(os.environ["FACTORY_GW_PROVS"].split(","))
ms=[m for m in os.environ["FACTORY_GW_MODELS"].split(",") if m.split("/",1)[0] in provs]
print(",".join(ms))')"
  fi
  [[ -z "$_gw_models" ]] && _gw_models="$(gw_default_models "$_gw_provs")"
  if [[ "$FACTORY_SESSION_MODE" != "inherit" ]]; then
    local _filtered
    _filtered="$(python3 - "$FACTORY_SESSION_MODE" "$_gw_provs" "$_gw_models" <<'PYMODE'
import sys
mode,provs,models=sys.argv[1:]
allowed={"lmstudio"} if mode=="local" else {"lmstudio","openrouter"} if mode=="free" else {"lmstudio","openrouter","opencode-go-claude"}
p=[v for v in provs.split(",") if v in allowed]
m=[v for v in models.split(",") if v.split("/",1)[0] in p and (v.startswith("lmstudio/") or (v.startswith("openrouter/") and v.endswith(":free")) or v.startswith("opencode-go-claude/"))]
p=[v for v in p if any(x.startswith(v+"/") for x in m)]
if not p or not m: sys.exit(1)
print(",".join(p)+"\t"+",".join(m))
PYMODE
)" || err "sin modelos gateway compatibles con modalidad $FACTORY_SESSION_MODE"
    _gw_provs="${_filtered%%$'\t'*}"; _gw_models="${_filtered#*$'\t'}"
    export FACTORY_ROUTER_ALLOW_LEGACY=0 FACTORY_GATEWAY_REQUIRE_REGISTRY=1
    if [[ "$FACTORY_SESSION_MODE" == "free" ]]; then export FACTORY_OPENCODE_AUTH_PROVIDERS=opencode
    elif [[ "$FACTORY_SESSION_MODE" == "local" ]]; then export FACTORY_NATIVE_OPENCODE_REAL=0 FACTORY_OPENCODE_AUTH_PROVIDERS=","
    fi
  fi
  export FACTORY_GATEWAY_PROVIDERS="$_gw_provs" FACTORY_GATEWAY_MODELS="$_gw_models"
  local _gw_src="registro persistido"
  [[ -n "${_derived:-}" ]] || _gw_src="defaults del launcher (registro sin filas gateway utilizables)"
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
  # P0 arranque cotidiano: la ruta OpenCode delega igual que Claude, con
  # topes explícitos y acotados (el operador puede fijarlos o desactivar
  # con FACTORY_NATIVE_OPENCODE_REAL=0). Sin esto, las sesiones interactivas
  # quedaban sin motor auxiliar utilizable y solo los harness lo habilitaban.
  export FACTORY_NATIVE_OPENCODE_REAL="${FACTORY_NATIVE_OPENCODE_REAL:-1}"
  export FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS="${FACTORY_NATIVE_OPENCODE_BUDGET_TOKENS:-60000}"
  export FACTORY_NATIVE_OPENCODE_TIMEOUT_MS="${FACTORY_NATIVE_OPENCODE_TIMEOUT_MS:-300000}"
  # Auto-activación de primer uso (§5): si el proyecto jamás tuvo fila de
  # activación, `start` (gesto expreso del operador) lo activa con el perfil
  # FACTORY_ACTIVATION_PROFILE (def. economic: perfil predeterminado del propietario). Si fue DESACTIVADO antes, se
  # respeta la desactivación: reactivar es un gesto separado (activate).
  if [[ "$(printf '%s' "$_ast" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("none" if d.get("activation") is None else ("active" if d.get("activated") else "inactive_declared"))' 2>/dev/null || echo none)" == "none" ]]; then
    local _prof="${FACTORY_ACTIVATION_PROFILE:-economic}"
    FACTORY_NATIVE_STATE_DIR="$state" node "$DIST/factory/runtime/project-activation.mjs" activate --project "$project" --profile "$_prof" >/dev/null \
      && { info "proyecto activado por primera vez (perfil $_prof)"; _prof_eff="$_prof"; } || info "AVISO: no se pudo auto-activar; usa factory-claude activate"
  elif [[ "$(printf '%s' "$_ast" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("1" if d.get("activated") else "0")' 2>/dev/null || echo 0)" != "1" ]]; then
    info "AVISO: el proyecto está DESACTIVADO (decisión previa conservada); la fábrica no regirá esta sesión salvo orden "/factory:activate"."
  fi
  cd "$project"
  # §4 resumen previo a la sesión (una sola copia del plugin: si está
  # instalado oficialmente se usa él sin --plugin-dir; si no, el artefacto).
  info "start: modalidad=$FACTORY_SESSION_MODE proyecto=$project perfil efectivo=$_prof_eff coordinador=$COORD_KIND (--settings $COORD_FILE) gateway=http://127.0.0.1:$port providers=$_gw_provs models=$_gw_models (fuente: $_gw_src)"
  local rc=0
  if [[ "${FACTORY_CLAUDE_USE_INSTALLED:-}" == "1" ]] || plugin_is_installed; then
    run_claude_session --settings "$COORD_FILE" || rc=$?
  else
    run_claude_session --plugin-dir "$DIST/factory" --settings "$COORD_FILE" || rc=$?
  fi
  exit "$rc"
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
  session_mode_validate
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
    start) cmd_start "$@" ;;
    coordinator) cmd_coordinator "$@" ;;
    models)
      case "${1:-health}" in
        health) python3 "$REPO_ROOT/native/models.py" catalog-health --state-dir "$STATE_DEFAULT" --summary ;;
        refresh) python3 "$REPO_ROOT/native/models.py" catalog-health --state-dir "$STATE_DEFAULT" --refresh --summary ;;
        list) if [[ -n "${2:-}" ]]; then python3 "$REPO_ROOT/native/models.py" catalog-health --state-dir "$STATE_DEFAULT" --provider "$2"; else python3 "$REPO_ROOT/native/models.py" catalog-health --state-dir "$STATE_DEFAULT" --list-catalogs; fi ;;
        *) err "uso: factory-claude models health|refresh|list" ;;
      esac ;;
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
