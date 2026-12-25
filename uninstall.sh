#!/bin/sh
set -eu

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
INSTALL_DIR="${DRAWIUM_INSTALL_DIR:-$DATA_HOME/drawium/app}"
BIN_DIR="${DRAWIUM_BIN_DIR:-$HOME/.local/bin}"
APPS_DIR="$DATA_HOME/applications"
MIME_DIR="$DATA_HOME/mime"

case "${1:-}" in
  -h|--help)
    cat <<'EOF'
Usage: sh uninstall.sh

Remove Drawium's installed application, runtime cache, launcher and desktop
integration. Drawings, shape libraries, recovery data and settings are preserved.

Use the same DRAWIUM_INSTALL_DIR, DRAWIUM_BIN_DIR and XDG_DATA_HOME overrides
used during installation.
EOF
    exit 0
    ;;
  "")
    ;;
  *)
    echo "Error: unknown option: $1" >&2
    exit 1
    ;;
esac

# The packaged script can also be run directly from an extracted bundle.
if [ -z "${DRAWIUM_INSTALL_DIR:-}" ] && [ -f "$0" ]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd -P)"
  if [ -x "$SCRIPT_DIR/drawium" ] && [ -f "$SCRIPT_DIR/resources/app/package.json" ]; then
    INSTALL_DIR="$SCRIPT_DIR"
  fi
fi

# Only recursively remove an actual Drawium application directory.
if [ -e "$INSTALL_DIR" ] || [ -L "$INSTALL_DIR" ]; then
  if [ ! -d "$INSTALL_DIR" ] || [ ! -f "$INSTALL_DIR/resources/app/package.json" ] ||
    ! grep -Eq '"name"[[:space:]]*:[[:space:]]*"drawium"' "$INSTALL_DIR/resources/app/package.json"; then
    echo "Error: $INSTALL_DIR is not a Drawium application directory." >&2
    exit 1
  fi
  INSTALL_ROOT="$(cd -- "$INSTALL_DIR" && pwd -P)"
  case "$INSTALL_ROOT" in
    /|"$(cd -- "$HOME" && pwd -P)"|"$DATA_HOME"|"$DATA_HOME/drawium")
      echo "Error: refusing to remove shared directory $INSTALL_ROOT." >&2
      exit 1
      ;;
  esac
fi

echo "Uninstalling Drawium..."
if [ -f "$INSTALL_DIR/file-icon.sh" ]; then
  sh "$INSTALL_DIR/file-icon.sh" remove
fi
rm -rf -- "$INSTALL_DIR" "$DATA_HOME/drawium/runtime"
rm -f -- "$BIN_DIR/drawium" "$APPS_DIR/drawium.desktop" "$MIME_DIR/packages/drawium.xml"

if command -v update-mime-database >/dev/null 2>&1 && [ -d "$MIME_DIR" ]; then
  update-mime-database "$MIME_DIR" >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1 && [ -d "$APPS_DIR" ]; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

echo "Drawium removed. Drawings, shape libraries, recovery data and settings are preserved."
