#!/bin/sh
set -eu

REPO="${DRAWIUM_REPO:-rishabyd/drawium}"
REQUESTED_VERSION="${DRAWIUM_VERSION:-latest}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
INSTALL_DIR="${DRAWIUM_INSTALL_DIR:-$DATA_HOME/drawium/app}"
BIN_DIR="${DRAWIUM_BIN_DIR:-$HOME/.local/bin}"
APPS_DIR="$DATA_HOME/applications"
MIME_DIR="$DATA_HOME/mime"
UNINSTALL=0
UPDATE=0

usage() {
  cat <<'EOF'
Drawium installer (Linux x64)

Usage:
  curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/install.sh | sh
  curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/install.sh | sh -s -- [options]

Options:
  --version <ver>   Install a specific version (e.g. 0.0.1 or v0.0.1)
  --uninstall       Remove Drawium binary, launcher, and desktop entries
  -h, --help        Show this help text

Environment overrides:
  DRAWIUM_REPO         GitHub owner/repo (default: rishabyd/drawium)
  DRAWIUM_VERSION      Version or "latest" (default: latest)
  DRAWIUM_INSTALL_DIR  Install directory (default: ~/.local/share/drawium/app)
  DRAWIUM_BIN_DIR      Launcher directory (default: ~/.local/bin)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    update)
      UPDATE=1
      shift
      ;;
    --version)
      if [ $# -lt 2 ]; then
        echo "Error: --version requires a value." >&2
        exit 1
      fi
      REQUESTED_VERSION="$2"
      shift 2
      ;;
    --version=*)
      REQUESTED_VERSION="${1#--version=}"
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ "$UPDATE" -eq 1 ]; then
  REQUESTED_VERSION=latest
fi

if [ "$UNINSTALL" -eq 1 ]; then
  if [ -f "$INSTALL_DIR/uninstall.sh" ]; then
    exec sh "$INSTALL_DIR/uninstall.sh"
  fi
  echo "Uninstalling Drawium..."
  rm -f "$BIN_DIR/drawium" "$APPS_DIR/drawium.desktop" "$MIME_DIR/packages/drawium.xml"
  rm -rf "$INSTALL_DIR"
  if command -v update-mime-database >/dev/null 2>&1 && [ -d "$MIME_DIR" ]; then
    update-mime-database "$MIME_DIR" >/dev/null 2>&1 || true
  fi
  if command -v update-desktop-database >/dev/null 2>&1 && [ -d "$APPS_DIR" ]; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi
  echo "Drawium removed. User settings and drawings were left untouched."
  exit 0
fi

OS="$(uname -s)"
ARCH="$(uname -m)"
if [ "$OS" != "Linux" ]; then
  echo "Error: Drawium installer currently supports Linux only (detected: $OS)." >&2
  exit 1
fi
case "$ARCH" in
  x86_64|amd64)
    PLATFORM="linux-x64"
    ;;
  *)
    echo "Error: Drawium installer currently supports x86_64 only (detected: $ARCH)." >&2
    exit 1
    ;;
esac

for cmd in curl tar xz; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' is not installed." >&2
    exit 1
  fi
done

if command -v sha256sum >/dev/null 2>&1; then
  SHA_CMD="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  SHA_CMD="shasum -a 256"
else
  echo "Error: need 'sha256sum' or 'shasum' to verify download integrity." >&2
  exit 1
fi

if [ "$REQUESTED_VERSION" = "latest" ]; then
  echo "Resolving latest release from https://github.com/$REPO..."
  API_URL="https://api.github.com/repos/$REPO/releases/latest"
  RELEASE_JSON="$(curl -fsSL -H "Accept: application/vnd.github+json" "$API_URL")" || {
    echo "Error: failed to fetch latest release metadata from $API_URL." >&2
    echo "Make sure a GitHub Release exists, or pass --version <ver>." >&2
    exit 1
  }
  TAG="$(printf '%s\n' "$RELEASE_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [ -z "$TAG" ]; then
    echo "Error: could not find tag_name in GitHub release response." >&2
    exit 1
  fi
  VERSION="${TAG#v}"
else
  case "$REQUESTED_VERSION" in
    v*)
      TAG="$REQUESTED_VERSION"
      VERSION="${REQUESTED_VERSION#v}"
      ;;
    *)
      TAG="v$REQUESTED_VERSION"
      VERSION="$REQUESTED_VERSION"
      ;;
  esac
fi

if [ "$UPDATE" -eq 1 ] && [ "$VERSION" = "${DRAWIUM_CURRENT_VERSION:-}" ]; then
  echo "Drawium $VERSION is already up to date."
  exit 0
fi

ARCHIVE="drawium-${VERSION}-${PLATFORM}.tar.xz"
BASE_URL="${DRAWIUM_RELEASE_BASE_URL:-https://github.com/$REPO/releases/download/$TAG}"
ARCHIVE_URL="${BASE_URL}/${ARCHIVE}"
CHECKSUM_URL="${ARCHIVE_URL}.sha256"

mkdir -p "$(dirname "$INSTALL_DIR")"
TMP_DIR="$(mktemp -d "$(dirname "$INSTALL_DIR")/.drawium-install.XXXXXX")"
OLD_DIR=""
cleanup() {
  if [ -n "$OLD_DIR" ] && [ -d "$OLD_DIR" ] && [ ! -d "$INSTALL_DIR" ]; then
    if ! mv "$OLD_DIR" "$INSTALL_DIR"; then
      echo "Error: previous installation is still available at $OLD_DIR." >&2
      return
    fi
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Downloading $ARCHIVE..."
curl -fL --progress-bar "$ARCHIVE_URL" -o "$TMP_DIR/$ARCHIVE" || {
  echo "Error: failed to download $ARCHIVE_URL" >&2
  exit 1
}

echo "Verifying SHA-256 checksum..."
curl -fsSL "$CHECKSUM_URL" -o "$TMP_DIR/$ARCHIVE.sha256" || {
  echo "Error: failed to download $CHECKSUM_URL" >&2
  exit 1
}
EXPECTED="$(awk '{print $1}' "$TMP_DIR/$ARCHIVE.sha256" | head -n 1)"
ACTUAL="$(cd "$TMP_DIR" && $SHA_CMD "$ARCHIVE" | awk '{print $1}')"
if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "Error: SHA-256 checksum mismatch for $ARCHIVE" >&2
  echo "  expected: ${EXPECTED:-<empty>}" >&2
  echo "  actual:   ${ACTUAL:-<empty>}" >&2
  exit 1
fi

echo "Extracting to $INSTALL_DIR..."
mkdir -p "$TMP_DIR/extract"
tar -xf "$TMP_DIR/$ARCHIVE" -C "$TMP_DIR/extract" --strip-components=1
if [ ! -x "$TMP_DIR/extract/drawium" ]; then
  echo "Error: extracted archive is missing executable 'drawium' binary." >&2
  exit 1
fi

if command -v ldd >/dev/null 2>&1; then
  MISSING_RUNTIME="$(LC_ALL=C ldd "$TMP_DIR/extract/drawium" 2>&1 |
    awk '/=> not found|version .* not found|Error loading shared library/')"
  if [ -n "$MISSING_RUNTIME" ]; then
    printf 'Drawium needs these Linux runtime libraries or library versions:\n%s\n' "$MISSING_RUNTIME" >&2
    echo "Install them with your distribution’s package manager, then run the installer again." >&2
    exit 1
  fi
fi

mkdir -p "$BIN_DIR" "$APPS_DIR" "$MIME_DIR/packages"
if [ -d "$INSTALL_DIR" ]; then
  OLD_DIR="$TMP_DIR/previous"
  mv "$INSTALL_DIR" "$OLD_DIR"
fi
mv -T "$TMP_DIR/extract" "$INSTALL_DIR"

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}
cat > "$BIN_DIR/drawium" <<EOF
#!/bin/sh
export DRAWIUM_BIN_DIR=$(shell_quote "$BIN_DIR")
export DRAWIUM_INSTALLED_DATA_HOME=$(shell_quote "$DATA_HOME")
export DRAWIUM_INSTALLED_REPO=$(shell_quote "$REPO")
exec $(shell_quote "$INSTALL_DIR/drawium") "\$@"
EOF
chmod 755 "$BIN_DIR/drawium"

cat > "$MIME_DIR/packages/drawium.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-excalidraw+json">
    <comment>Excalidraw drawing</comment>
    <sub-class-of type="application/json"/>
    <glob pattern="*.excalidraw"/>
  </mime-type>
</mime-info>
EOF

cat > "$APPS_DIR/drawium.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Drawium
Comment=Fast offline local Excalidraw editor
Exec="$BIN_DIR/drawium" %F
Icon=$INSTALL_DIR/drawium.svg
Terminal=false
Categories=Graphics;2DGraphics;VectorGraphics;
MimeType=application/x-excalidraw+json;
StartupWMClass=drawium
EOF

if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$MIME_DIR" >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

echo "Drawium $VERSION installed!"
echo "  Binary:   $INSTALL_DIR/drawium"
echo "  Launcher: $BIN_DIR/drawium"
case ":${PATH:-}:" in
  *":$BIN_DIR:"*)
    echo "Run 'drawium' or launch Drawium from your app menu."
    ;;
  *)
    echo "Note: add '$BIN_DIR' to your PATH to run 'drawium' from the terminal."
    ;;
esac
