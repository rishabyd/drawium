# Drawium

A fast, offline Excalidraw desktop editor for Linux GNOME/Wayland powered by **Electron**, the official **`@excalidraw/excalidraw`** engine, and **Bun** for building/testing. `.excalidraw` is the sole drawing format.

## Install (Linux x64)

```sh
curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/install.sh | sh
```

Options (via `sh -s --`): `--version 0.0.1`, `--uninstall`.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/uninstall.sh | sh
```

From an extracted release bundle or a local checkout, run `./uninstall.sh`.
Drawings, shape libraries, recovery data, and settings are preserved.

## Features

- **Compact frameless titlebar** (`frame: false`): uses a 30px draggable headerbar with a centered filename, unsaved indicator, flat window controls, double-click to maximize, and **automatic light/dark theme sync** with Excalidraw.
- **100% official Excalidraw engine (`@excalidraw/excalidraw`)**: full fidelity for rough sketch strokes, hachure fills, fonts, arrows/bindings, frames, images, clipboard, libraries, and SVG/PNG exports. Updates are `bun update @excalidraw/excalidraw`.
- **Zero local server, zero open ports**: serves the prebuilt offline React bundle and all `.woff2` fonts over a privileged `drawium://app/` protocol with strict Electron security (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSP).
- **Fast hot path**: drawing changes are tracked via refs and lightweight snapshots of element versions, canvas settings, and referenced images. The dirty dot, title, and theme update directly without re-rendering the app on each edit. Recovery autosave is debounced and scheduled via `requestIdleCallback`.
- **Native Wayland GPU flags**: enables `ozone-platform=wayland`, `enable-gpu-rasterization`, `enable-zero-copy`, and `ignore-gpu-blocklist`.
- **Native XDG file dialogs & atomic saves**: uses Electron's `dialog.showOpenDialog` / `showSaveDialog` (no `zenity` wrapper), writes temp file → `fsync` → `rename`, detects external disk edits via SHA-256 hash, and stores crash recovery / recent drawings / shape libraries in XDG directories (`~/.local/state/drawium`, `~/.config/drawium`, `~/.local/share/drawium`).
- **Multi-tab editing**: open multiple drawings in one Drawium window with independent undo/redo history, viewport, dirty indicators, and crash recovery. Opening a drawing that's already open focuses its tab. Drawium restores the tab order and unsaved snapshots on restart.

## Commands

```sh
bun install              # Install dependencies
bun node_modules/electron/install.js   # Download Electron binary (first time, since Bun skips postinstall)
bun run build            # Build offline web bundle + fonts + Electron main/preload
bun run start            # Launch Drawium
bun run start -- fixtures/scene.excalidraw
bun run typecheck        # Type-check with tsc
bun test                 # Run storage & validation tests
bun run package          # Build smallest distributable dist/drawium-<ver>-linux-x64.tar.xz (+ .sha256)
bun run package -- --no-cjk # Smaller *-no-cjk.tar.xz without the 13 MB Xiaolai CJK font
bun run package -- --sfx # Build single-file self-extracting compressed .run executable
bun run package -- --zstd # Faster zstd --ultra -22 .tar.zst (or --gzip for .tar.gz)

./scripts/install-desktop.sh   # Install ~/.local/bin/drawium & .excalidraw MIME entry
```

Keyboard shortcuts: `Ctrl+N` / `Ctrl+T` (New tab), `Ctrl+O` (Open), `Ctrl+S` (Save), `Ctrl+Shift+S` (Save As), `Ctrl+W` (Close tab), `Ctrl+Tab` / `Ctrl+Shift+Tab` (Switch tabs), plus all standard Excalidraw shortcuts.

## Updating Excalidraw

```sh
bun update @excalidraw/excalidraw
bun run build
```
