#!/usr/bin/env bash
# Launcher del gateway FAMR (Misión III §2/§4, operador). SIN source/eval:
# el archivo de secretos se PARSEA como datos con un cargador estricto.
# - Propietario = euid, permisos 600, sin symlinks (archivo ni directorio).
# - Lista cerrada de variables; líneas malformadas o duplicadas rechazan todo.
# - Solo se inyectan credenciales de proveedores HABILITADOS según
#   FACTORY_GATEWAY_PROVIDERS (def. openrouter). FACTORY_PROVIDER_KEY_APMIX
#   jamás se inyecta (proveedor no identificado).
# - Los valores nunca se imprimen; FACTORY_GATEWAY_DRY_RUN=1 lista SOLO nombres.
# Uso: FACTORY_GATEWAY_TOKEN=<token> scripts/run-factory-gateway.sh [STATE_DIR]
set -euo pipefail

# Resolver symlinks del propio launcher (mismo patrón que factory-claude.sh).
REAL_SCRIPT="${BASH_SOURCE[0]}"
while [[ -L "$REAL_SCRIPT" ]]; do
  _link_dir="$(cd "$(dirname "$REAL_SCRIPT")" && pwd)"
  REAL_SCRIPT="$(readlink "$REAL_SCRIPT")"
  [[ "$REAL_SCRIPT" == /* ]] || REAL_SCRIPT="$_link_dir/$REAL_SCRIPT"
done
SCRIPT_DIR="$(cd "$(dirname "$REAL_SCRIPT")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
STATE_DIR="${1:-${FACTORY_NATIVE_STATE_DIR:-${FACTORY_GATEWAY_STATE_DIR:-$HOME/.local/state/factory-gateway}}}"
SECRETS_FILE="${FACTORY_SECRETS_FILE:-$HOME/.config/software-factory/secrets/providers.env}"
PROVIDERS_CSV="${FACTORY_GATEWAY_PROVIDERS:-openrouter}"

reject() { echo "RECHAZADO: $1" >&2; exit 2; }

[[ -n "${FACTORY_GATEWAY_TOKEN:-}" ]] || reject "define FACTORY_GATEWAY_TOKEN en el entorno del operador (no lo escribas en archivos del repo)."
[[ -f "$STATE_DIR/control-center/control-center.sqlite" ]] || reject "estado nativo no inicializado en $STATE_DIR (inicializa con el launcher factory-claude o una sesión del plugin)."

# --- Cargador estricto de secretos (datos, jamás código) ---
declare -A _KEY_FOR_PROVIDER=(
  [openrouter]=OPENROUTER_API_KEY
  [groq]=GROQ_API_KEY
  [nvidia]=NVIDIA_API_KEY
  [opencode-go]=OPENCODE_GO_API_KEY
  [opencode-go-claude]=OPENCODE_GO_API_KEY
)
declare -A _ALLOWED_NAMES=(
  [OPENROUTER_API_KEY]=1 [GROQ_API_KEY]=1 [NVIDIA_API_KEY]=1
  [OPENCODE_GO_API_KEY]=1 [FACTORY_PROVIDER_KEY_APMIX]=1
)
declare -A _INJECT=()
IFS=',' read -ra _PROVS <<< "$PROVIDERS_CSV"
for _p in "${_PROVS[@]}"; do
  _p="${_p//[[:space:]]/}"
  if [[ "$_p" == "lmstudio" ]]; then
    # Misión final §5: proveedor local SIN clave. Solo loopback; jamás un
    # endpoint arbitrario ni una API key falsa. El upstream por defecto es
    # el servidor local del operador (127.0.0.1:1234); FACTORY_GATEWAY_UPSTREAM_LMSTUDIO
    # solo puede apuntar a loopback.
    _LM_UP="${FACTORY_GATEWAY_UPSTREAM_LMSTUDIO:-http://127.0.0.1:1234/v1}"
    [[ "$_LM_UP" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?(/[^[:space:]]*)?$ ]] || reject "FACTORY_GATEWAY_UPSTREAM_LMSTUDIO debe ser loopback (127.0.0.1/localhost/[::1]); recibido no-loopback: ${_LM_UP}"
    export FACTORY_GATEWAY_UPSTREAM_LMSTUDIO="$_LM_UP"
    LOADED_LMSTUDIO=1
    continue
  fi
  [[ -n "${_KEY_FOR_PROVIDER[$_p]:-}" ]] || reject "proveedor no reconocido en FACTORY_GATEWAY_PROVIDERS: ${_p} (sin mapeo de credencial cerrado)."
  _INJECT["${_KEY_FOR_PROVIDER[$_p]}"]=1
done

LOADED_NAMES=()
if [[ -f "$SECRETS_FILE" ]]; then
  [[ ! -L "$SECRETS_FILE" ]] || reject "el archivo de secretos es un enlace simbólico; fail-closed."
  _sdir="$(dirname "$SECRETS_FILE")"
  [[ ! -L "$_sdir" ]] || reject "el directorio de secretos es un enlace simbólico; fail-closed."
  _owner="$(stat -c '%u' "$SECRETS_FILE")"
  [[ "$_owner" == "$(id -u)" ]] || reject "propietario del archivo de secretos distinto del euid."
  _mode="$(stat -c '%a' "$SECRETS_FILE")"
  [[ "$_mode" == "600" ]] || reject "permisos del archivo de secretos deben ser 600 (tiene $_mode); reaprovisiona con scripts/provision-provider-secrets.py."
  declare -A _SEEN=()
  while IFS= read -r _line || [[ -n "$_line" ]]; do
    [[ -z "$_line" || "$_line" == \#* ]] && continue
    if [[ ! "$_line" =~ ^([A-Z][A-Z0-9_]{2,63})=([A-Za-z0-9][A-Za-z0-9._~+/@:=-]*)$ ]]; then
      reject "línea de secretos malformada (formato NOMBRE=valor con charset de clave); nada se inyectó."
    fi
    _name="${BASH_REMATCH[1]}"; _value="${BASH_REMATCH[2]}"
    [[ ${#_value} -le 512 ]] || reject "valor demasiado largo para ${_name}."
    [[ -n "${_ALLOWED_NAMES[$_name]:-}" ]] || reject "variable no autorizada en el archivo de secretos: ${_name} (lista cerrada)."
    [[ -z "${_SEEN[$_name]:-}" ]] || reject "variable duplicada en el archivo de secretos: ${_name}."
    _SEEN["$_name"]=1
    if [[ -n "${_INJECT[$_name]:-}" ]]; then
      export "${_name}=${_value}"
      LOADED_NAMES+=("$_name")
    fi
    unset _value
  done < "$SECRETS_FILE"
else
  echo "AVISO: sin archivo de secretos en $SECRETS_FILE; el gateway fallará cerrado al upstream." >&2
fi

# Ruta Claude→Go (opencode-go-claude): si la clave Go no está en el archivo
# de secretos ni en el entorno, se toma SOLO para este proceso desde el
# ANTHROPIC_AUTH_TOKEN que el operador ya configuró para Claude Code en
# ~/.claude/settings.json (jamás se escribe en estado, logs ni repo).
if [[ -n "${_INJECT[OPENCODE_GO_API_KEY]:-}" && -z "${OPENCODE_GO_API_KEY:-}" && -f "$HOME/.claude/settings.json" ]]; then
  _go_tok="$(python3 -c 'import json,sys
try:
    e=json.load(open("'$HOME'/.claude/settings.json")).get("env",{})
    sys.stdout.write(e.get("ANTHROPIC_AUTH_TOKEN") or e.get("ANTHROPIC_API_KEY") or "")
except Exception: pass' 2>/dev/null || true)"
  if [[ -n "$_go_tok" ]]; then export OPENCODE_GO_API_KEY="$_go_tok"; LOADED_NAMES+=("OPENCODE_GO_API_KEY(desde settings de Claude Code, solo proceso)"); fi
  unset _go_tok
fi

if [[ "${FACTORY_GATEWAY_DRY_RUN:-}" == "1" ]]; then
  echo "DRY-RUN OK: variables inyectadas (solo nombres): ${LOADED_NAMES[*]:-(ninguna)}${LOADED_LMSTUDIO:+ FACTORY_GATEWAY_UPSTREAM_LMSTUDIO(loopback,sin-clave)}"
  exit 0
fi

export FACTORY_NATIVE_STATE_DIR="$STATE_DIR"
export FACTORY_GATEWAY_STATE_DIR="$STATE_DIR"
export FACTORY_GATEWAY_REQUIRE_REGISTRY="${FACTORY_GATEWAY_REQUIRE_REGISTRY:-1}"
export FACTORY_GATEWAY_PROVIDERS="$PROVIDERS_CSV"
export FACTORY_GATEWAY_UPSTREAM_OPENROUTER="${FACTORY_GATEWAY_UPSTREAM_OPENROUTER:-https://openrouter.ai/api/v1}"
export FACTORY_GATEWAY_PROTOCOL_OPENROUTER="${FACTORY_GATEWAY_PROTOCOL_OPENROUTER:-anthropic}"
export FACTORY_GATEWAY_PROTOCOL_LMSTUDIO="${FACTORY_GATEWAY_PROTOCOL_LMSTUDIO:-openai}"
export FACTORY_GATEWAY_KEYENV_OPENROUTER="${FACTORY_GATEWAY_KEYENV_OPENROUTER:-OPENROUTER_API_KEY}"
# Go vía endpoint Anthropic oficial (ruta Claude Code): mismo plan Go, protocolo anthropic.
export FACTORY_GATEWAY_UPSTREAM_OPENCODE_GO_CLAUDE="${FACTORY_GATEWAY_UPSTREAM_OPENCODE_GO_CLAUDE:-https://opencode.ai/inference/go/anthropic}"
export FACTORY_GATEWAY_PROTOCOL_OPENCODE_GO_CLAUDE="${FACTORY_GATEWAY_PROTOCOL_OPENCODE_GO_CLAUDE:-anthropic}"
export FACTORY_GATEWAY_KEYENV_OPENCODE_GO_CLAUDE="${FACTORY_GATEWAY_KEYENV_OPENCODE_GO_CLAUDE:-OPENCODE_GO_API_KEY}"
export FACTORY_GATEWAY_KEYENV_GROQ="${FACTORY_GATEWAY_KEYENV_GROQ:-GROQ_API_KEY}"
export FACTORY_GATEWAY_KEYENV_NVIDIA="${FACTORY_GATEWAY_KEYENV_NVIDIA:-NVIDIA_API_KEY}"
export FACTORY_GATEWAY_UPSTREAM_GROQ="${FACTORY_GATEWAY_UPSTREAM_GROQ:-https://api.groq.com/openai/v1}"
export FACTORY_GATEWAY_PROTOCOL_GROQ="${FACTORY_GATEWAY_PROTOCOL_GROQ:-openai}"
export FACTORY_GATEWAY_UPSTREAM_NVIDIA="${FACTORY_GATEWAY_UPSTREAM_NVIDIA:-https://integrate.api.nvidia.com/v1}"
export FACTORY_GATEWAY_PROTOCOL_NVIDIA="${FACTORY_GATEWAY_PROTOCOL_NVIDIA:-openai}"
if [[ -z "${FACTORY_GATEWAY_MODELS:-}" ]]; then
  # Mixto por defecto cuando se piden ambos proveedores (sin esta rama, el
  # conjunto mixto quedaba limitado en silencio al modelo de OpenRouter).
  _models=""
  [[ "$PROVIDERS_CSV" == *"opencode-go-claude"* ]] && _models="opencode-go-claude/deepseek-v4.1-flash,opencode-go-claude/glm-5.3-flash,opencode-go-claude/mimo-v2.6-flash,opencode-go-claude/muse-ember-1.1-free"
  [[ "$PROVIDERS_CSV" == *"openrouter"* ]] && _models="${_models:+$_models,}openrouter/meta/muse-ember-1.1:free"
  [[ "$PROVIDERS_CSV" == *"groq"* ]] && _models="${_models:+$_models,}groq/openai/gpt-oss-20b,groq/openai/gpt-oss-120b"
  [[ "$PROVIDERS_CSV" == *"nvidia"* ]] && _models="${_models:+$_models,}nvidia/z-ai/glm-5.3-flash"
  [[ "$PROVIDERS_CSV" == *"lmstudio"* ]] && _models="${_models:+$_models,}lmstudio/qwen3-coder-30b-a3b-instruct-q4km-autoround"
  export FACTORY_GATEWAY_MODELS="${_models:-openrouter/meta/muse-ember-1.1:free}"
fi
export FACTORY_GATEWAY_PORT="${FACTORY_GATEWAY_PORT:-0}"

exec node "$REPO_ROOT/native/dist/factory/runtime/gateway.mjs"
