#!/bin/sh
set -eu

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
THEME_DIR="$DATA_HOME/icons/hicolor"
ICON_DIR="$THEME_DIR/scalable/mimetypes"
MIME_ICON="$ICON_DIR/application-x-excalidraw+json.svg"
OWNED_ICON="drawium-excalidraw-file.svg"

refresh_cache() {
  touch -- "$THEME_DIR"
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -f -t "$THEME_DIR" || true
  fi
}

owns_icon() {
  [ -L "$MIME_ICON" ] && [ "$(readlink -- "$MIME_ICON")" = "$OWNED_ICON" ]
}

if [ "${1:-}" = "remove" ] && [ "$#" -eq 1 ]; then
  if owns_icon; then
    rm -f -- "$MIME_ICON" "$ICON_DIR/$OWNED_ICON"
    refresh_cache
  fi
  exit 0
fi

if [ "$#" -ne 0 ]; then
  echo "Usage: sh file-icon.sh [remove]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd -P)"
SOURCE="$SCRIPT_DIR/excalidraw-file-icon.svg"
if [ ! -f "$SOURCE" ]; then
  echo "Error: Excalidraw icon asset is missing." >&2
  exit 1
fi

mkdir -p -- "$ICON_DIR"
if { [ -e "$MIME_ICON" ] || [ -L "$MIME_ICON" ]; } && ! owns_icon; then
  if cmp -s -- "$SOURCE" "$MIME_ICON"; then
    echo "The Excalidraw file icon is already installed."
    exit 0
  fi
  echo "Error: an icon is already installed at $MIME_ICON." >&2
  exit 1
fi

TEMP_ICON="$(mktemp "$ICON_DIR/.drawium-excalidraw-file.XXXXXX")"
trap 'rm -f -- "$TEMP_ICON"' EXIT
install -m 644 -- "$SOURCE" "$TEMP_ICON"
mv -fT -- "$TEMP_ICON" "$ICON_DIR/$OWNED_ICON"
if ! owns_icon; then
  ln -sT -- "$OWNED_ICON" "$MIME_ICON" || owns_icon
fi
refresh_cache
echo "Installed the Excalidraw file icon. Reopen your file manager if the icon hasn’t refreshed."
