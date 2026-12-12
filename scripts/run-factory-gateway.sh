#!/usr/bin/env bash
# Launcher del gateway FAMR (Fase VI, operador). Sin secretos en el repo:
# las claves se cargan desde ~/.config/software-factory/secrets/providers.env
# (aprovisionado por scripts/provision-provider-secrets.py, permisos 600).
# Uso: FACTORY_GATEWAY_TOKEN=<token> scripts/run-factory-gateway.sh [STATE_DIR]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
STATE_DIR="${1:-${FACTORY_GATEWAY_STATE_DIR:-$HOME/.local/state/factory-gateway}}"
SECRETS_FILE="${FACTORY_SECRETS_FILE:-$HOME/.config/software-factory/secrets/providers.env}"

if [[ -z "${FACTORY_GATEWAY_TOKEN:-}" ]]; then
  echo "RECHAZADO: define FACTORY_GATEWAY_TOKEN en el entorno del operador (no lo escribas en archivos del repo)." >&2
  exit 2
fi
if [[ ! -f "$STATE_DIR/control-center/control-center.sqlite" ]]; then
  echo "RECHAZADO: estado FAMR no inicializado en $STATE_DIR (inicializa con una sesión del plugin y registra modelos con native/models.py)." >&2
  exit 2
fi
if [[ -f "$SECRETS_FILE" ]]; then
  mode="$(stat -c '%a' "$SECRETS_FILE")"
  if [[ "$mode" != "600" ]]; then
    echo "RECHAZADO: $SECRETS_FILE debe tener permisos 600 (tiene $mode); reaprovisiona con scripts/provision-provider-secrets.py" >&2
    exit 2
  fi
  set -a
  # shellcheck disable=SC1090
  . "$SECRETS_FILE"
  set +a
else
  echo "AVISO: sin archivo de secretos en $SECRETS_FILE; el gateway fallará cerrado al upstream." >&2
fi

export FACTORY_GATEWAY_STATE_DIR="$STATE_DIR"
export FACTORY_GATEWAY_REQUIRE_REGISTRY="${FACTORY_GATEWAY_REQUIRE_REGISTRY:-1}"
export FACTORY_GATEWAY_PROVIDERS="${FACTORY_GATEWAY_PROVIDERS:-openrouter}"
export FACTORY_GATEWAY_UPSTREAM_OPENROUTER="${FACTORY_GATEWAY_UPSTREAM_OPENROUTER:-https://openrouter.ai/api/v1}"
export FACTORY_GATEWAY_PROTOCOL_OPENROUTER="${FACTORY_GATEWAY_PROTOCOL_OPENROUTER:-anthropic}"
export FACTORY_GATEWAY_KEYENV_OPENROUTER="${FACTORY_GATEWAY_KEYENV_OPENROUTER:-OPENROUTER_API_KEY}"
export FACTORY_GATEWAY_MODELS="${FACTORY_GATEWAY_MODELS:-openrouter/meta/muse-ember-1.1:free}"
export FACTORY_GATEWAY_PORT="${FACTORY_GATEWAY_PORT:-0}"

exec node "$REPO_ROOT/native/dist/factory/runtime/gateway.mjs"
