#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ ! -f "$root/build/electron/main.cjs" ]]; then
  echo "build/electron/main.cjs not found. Run 'bun run build' first." >&2
  exit 1
fi

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/mime/packages"

cat > "$HOME/.local/bin/drawium" <<EOF
#!/usr/bin/env bash
exec "$root/node_modules/.bin/electron" "$root/build/electron/main.cjs" "\$@"
EOF
chmod 755 "$HOME/.local/bin/drawium"

cat > "$HOME/.local/share/mime/packages/drawium.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-excalidraw+json">
    <comment>Excalidraw drawing</comment>
    <sub-class-of type="application/json"/>
    <glob pattern="*.excalidraw"/>
  </mime-type>
</mime-info>
EOF

cat > "$HOME/.local/share/applications/drawium.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Drawium
Comment=Fast offline local Excalidraw editor
Exec="$HOME/.local/bin/drawium" %f
Terminal=false
Categories=Graphics;2DGraphics;VectorGraphics;
MimeType=application/x-excalidraw+json;
StartupWMClass=drawium
EOF

if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$HOME/.local/share/mime" || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" || true
fi

echo "Installed ~/.local/bin/drawium and .excalidraw desktop association."
