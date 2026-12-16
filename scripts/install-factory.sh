#!/usr/bin/env bash
# install-factory — instalación única de usuario de Software Factory (Misión final §2.1).
# Reutiliza los mecanismos OFICIALES de Claude Code (marketplace + plugin) y el
# launcher existente. Sin sudo; jamás reemplaza el ejecutable `claude` ni toca
# aliases/configuración global salvo el registro propio del plugin.
#
# Uso:
#   scripts/install-factory.sh [--dry-run] [--skip-plugin] [--force-link]
#   FACTORY_CLAUDE_SKIP_GATEWAY=1 scripts/install-factory.sh   (solo docs de uso)
#
# Qué hace (idempotente y reversible):
#   1. Artefacto: si falta, lo construye; si existe, usa `factory-claude update`
#      (respaldo previo + rebuild + validate strict). Nunca borra a mano.
#   2. PATH: enlace ~/.local/bin/factory-claude -> scripts/factory-claude.sh
#      (se niega a sobrescribir un archivo ajeno sin --force-link).
#   3. Plugin: `claude plugin marketplace add <repo>/native/dist` (si falta) y
#      `claude plugin install factory@factory-local` (o update si ya estaba).
# Desinstalación conservando datos: ver README (uninstall del plugin + quitar
# el enlace); el estado en ~/.local/state/factory-gateway NO se borra aquí.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
DIST="$REPO_ROOT/native/dist"
BIN_DIR="${HOME}/.local/bin"
LINK="$BIN_DIR/factory-claude"
TARGET="$REPO_ROOT/scripts/factory-claude.sh"
DRY_RUN=0; SKIP_PLUGIN=0; FORCE_LINK=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY_RUN=1 ;;
    --skip-plugin) SKIP_PLUGIN=1 ;;
    --force-link) FORCE_LINK=1 ;;
    -h|--help) sed -n '2,20p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "ERROR: argumento desconocido: $a (usa --dry-run|--skip-plugin|--force-link)" >&2; exit 2 ;;
  esac
done
run() {
  if [[ "$DRY_RUN" == "1" ]]; then echo "DRY-RUN: $*"; else echo "+ $*"; "$@"; fi
}
err() { echo "ERROR: $*" >&2; exit 2; }

command -v claude >/dev/null 2>&1 || err "no se encontró el CLI oficial 'claude' en PATH; instálalo primero (esta fábrica no lo reemplaza)."

# 1) Artefacto del plugin (con respaldo; jamás rm a mano — corrección §8.10)
if [[ "$DRY_RUN" == "1" ]]; then
  if [[ -d "$DIST/factory" ]]; then
    echo "DRY-RUN: artefacto existente -> bash scripts/factory-claude.sh update   # respaldo + rebuild + validate"
  else
    echo "DRY-RUN: sin artefacto -> python3 native/build.py"
  fi
elif [[ -d "$DIST/factory" ]]; then
  bash "$TARGET" update
else
  (cd "$REPO_ROOT" && python3 native/build.py)
fi
[[ "$DRY_RUN" == "1" || -d "$DIST/factory" ]] || err "el artefacto no quedó construido en $DIST/factory"

# 2) Enlace en PATH de usuario (sin sudo, reversible)
if [[ -L "$LINK" && "$(readlink "$LINK")" == "$TARGET" ]]; then
  echo "enlace ya presente: $LINK -> $TARGET"
elif [[ -e "$LINK" && "$FORCE_LINK" != "1" ]]; then
  err "$LINK ya existe y no es nuestro enlace; revísalo o usa --force-link consciente (no se sobrescribe sin permiso)."
else
  run mkdir -p "$BIN_DIR"
  run ln -sfn "$TARGET" "$LINK"
  echo "enlace: $LINK -> $TARGET"
fi
case ":$PATH:" in
  *":$BIN_DIR:"*) : ;;
  *) echo "AVISO: $BIN_DIR no está en tu PATH; añade: export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac

# 3) Marketplace + plugin por mecanismo oficial
if [[ "$SKIP_PLUGIN" == "1" ]]; then
  echo "plugin: OMITIDO (--skip-plugin). Comando exacto cuando quieras:"
  echo "  claude plugin marketplace add \"$DIST\" && claude plugin install factory@factory-local"
else
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "DRY-RUN: claude plugin marketplace add \"$DIST\"   # si factory-local no está en la lista"
    echo "DRY-RUN: claude plugin install factory@factory-local   # o update si ya estaba instalado"
  else
    if claude plugin marketplace list 2>/dev/null | grep -q "factory-local"; then
      echo "marketplace factory-local ya registrado"
    else
      claude plugin marketplace add "$DIST"
    fi
    if claude plugin list 2>/dev/null | grep -q "factory@factory-local"; then
      # Misma versión (p. ej. 0.1.0-rc.8): `claude plugin update` es un no-op
      # silencioso y la caché conserva el artefacto anterior (deriva de ocho
      # archivos detectada 2026-12-15, Fase 1). Se fuerza recopia limpia:
      # desinstalar conservando datos + instalar desde el marketplace local.
      echo "plugin ya instalado; resincronizando caché en la misma versión (requiere reiniciar la sesión para aplicar)"
      claude plugin marketplace update factory-local || true
      claude plugin uninstall --keep-data factory@factory-local
      claude plugin install factory@factory-local
    else
      claude plugin install factory@factory-local
    fi
    claude plugin list 2>/dev/null | grep -A2 "factory@factory-local" || err "el plugin no aparece en 'claude plugin list' tras instalar"
  fi
fi

echo "OK: instalación de usuario preparada/aplicada."
echo "Siguiente paso: abre una sesión NUEVA de Claude Code (los hooks/MCP se cargan al arrancar)"
echo "y dentro del proyecto ejecuta: /factory:activate"
echo "Desinstalar conservando datos: claude plugin uninstall factory@factory-local && rm \"$LINK\"  (el estado NO se borra)"
