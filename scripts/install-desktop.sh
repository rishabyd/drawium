#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="${DRAWIUM_BIN_DIR:-$HOME/.local/bin}"

if [[ ! -f "$root/build/electron/main.cjs" || ! -f "$root/build/web/drawium.svg" ]]; then
  echo "Build files not found. Run 'bun run build' first." >&2
  exit 1
fi

mkdir -p "$BIN_DIR" "$DATA_HOME/applications" "$DATA_HOME/mime/packages"

cat > "$BIN_DIR/drawium" <<EOF
#!/usr/bin/env bash
exec "$root/node_modules/.bin/electron" "$root/build/electron/main.cjs" "\$@"
EOF
chmod 755 "$BIN_DIR/drawium"

cat > "$DATA_HOME/mime/packages/drawium.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-excalidraw+json">
    <comment>Excalidraw drawing</comment>
    <sub-class-of type="application/json"/>
    <glob pattern="*.excalidraw"/>
  </mime-type>
</mime-info>
EOF

cat > "$DATA_HOME/applications/drawium.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Drawium
Comment=Fast offline local Excalidraw editor
Exec="$BIN_DIR/drawium" %F
Icon=$root/build/web/drawium.svg
Terminal=false
Categories=Graphics;2DGraphics;VectorGraphics;
MimeType=application/x-excalidraw+json;
StartupWMClass=drawium
EOF

if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$DATA_HOME/mime" || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DATA_HOME/applications" || true
fi

echo "Installed $BIN_DIR/drawium and .excalidraw desktop association."
