# Excali

A fast, offline Excalidraw desktop editor for Linux GNOME/Wayland powered by **Electron**, the official **`@excalidraw/excalidraw`** engine, and **Bun** for building/testing. `.excalidraw` is the sole drawing format.

## Features

- **Custom GNOME/Adwaita-matched frameless titlebar** (`frame: false`): replaces Chromium's ugly fallback Wayland CSD bar with a sleek 38px headerbar (`-webkit-app-region: drag`), centered filename + animated unsaved dot, circular GNOME-style window buttons (minimize, maximize/restore, close), double-click to maximize, and **automatic light/dark theme sync** with Excalidraw.
- **100% official Excalidraw engine (`@excalidraw/excalidraw`)**: full fidelity for rough sketch strokes, hachure fills, fonts, arrows/bindings, frames, images, clipboard, libraries, and SVG/PNG exports. Updates are `bun update @excalidraw/excalidraw`.
- **Zero local server, zero open ports**: serves the prebuilt offline React bundle and all `.woff2` fonts over a privileged `excali://app/` protocol with strict Electron security (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSP).
- **Fast hot path**: zero React `setState` inside `onChange` — dirty dot, title, theme, and scene versions update via refs and direct DOM updates; recovery autosave is debounced and scheduled via `requestIdleCallback`.
- **Native Wayland GPU flags**: enables `ozone-platform=wayland`, `enable-gpu-rasterization`, `enable-zero-copy`, and `ignore-gpu-blocklist`.
- **Native XDG file dialogs & atomic saves**: uses Electron's `dialog.showOpenDialog` / `showSaveDialog` (no `zenity` wrapper), writes temp file → `fsync` → `rename`, detects external disk edits via SHA-256 hash, and stores crash recovery / recent drawings / shape libraries in XDG directories (`~/.local/state/excali`, `~/.config/excali`, `~/.local/share/excali`).

## Commands

```sh
bun install              # Install dependencies
bun node_modules/electron/install.js   # Download Electron binary (first time, since Bun skips postinstall)
bun run build            # Build offline web bundle + fonts + Electron main/preload
bun run start            # Launch Excali
bun run start -- fixtures/scene.excalidraw
bun run typecheck        # Type-check with tsc
bun test                 # Run storage & validation tests

./scripts/install-desktop.sh   # Install ~/.local/bin/excali & .excalidraw MIME entry
```

Keyboard shortcuts: `Ctrl+N` (New), `Ctrl+O` (Open), `Ctrl+S` (Save), `Ctrl+Shift+S` (Save As), plus all standard Excalidraw shortcuts.

## Updating Excalidraw

```sh
bun update @excalidraw/excalidraw
bun run build
```
