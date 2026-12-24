<img src="web/drawium.svg" alt="Drawium icon" width="64" height="64">

# Drawium

Drawium is an offline desktop editor for `.excalidraw` files on Linux, built with Electron and the Excalidraw editor.

- Open multiple drawings in one window. Each tab keeps its own undo history and canvas view.
- Open drawings directly from your file manager. Opening a file again focuses its existing tab.
- Restore open tabs on startup and recover unsaved drawings after a crash.
- Export drawings as PNG or SVG.
- Choose System, Light, or Dark appearance in Settings (`Ctrl+,`).

## Install

Linux x64. Run the installer, then open **Drawium** from your app menu.

```sh
curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/install.sh | sh
```

## Update

Quit Drawium and run the installer again. It installs the latest release and keeps your local data.

```sh
curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/install.sh | sh
```

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/uninstall.sh | sh
```

Uninstalling preserves drawings, settings, shape libraries, and recovery data.
