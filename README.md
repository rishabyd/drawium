<img src="web/drawium.svg" alt="Drawium icon" width="64" height="64">

# Drawium

Drawium is an offline desktop editor for `.excalidraw` files on Linux, built with Electron and the Excalidraw editor.

- Open multiple drawings in one window. Each tab keeps its own undo history and canvas view.
- Open drawings directly from your file manager. Opening a file again focuses its existing tab.
- Restore open tabs on startup and recover unsaved drawings after a crash.
- Export drawings as PNG or SVG.
- Choose System, Light, or Dark appearance in Settings (`Ctrl+,`).

## Install

Drawium targets glibc-based Linux x64 on Wayland with GNOME or KDE Plasma. Run the installer, then open **Drawium** from your app menu.

```sh
curl -fsSL https://raw.githubusercontent.com/rishabyd/drawium/main/install.sh | sh
```

## File icon

To show the [official Excalidraw artwork](https://github.com/excalidraw/excalidraw/blob/530249037255868350dc5365b252ccddfa93e04d/public/favicon.svg) on `.excalidraw` files in your file manager, run:

```sh
drawium file-icon
```

This installs into the shared Linux icon theme used by GNOME and Plasma. From the checkout, run `sh scripts/file-icon.sh`.

## Update

Quit Drawium, then run:

```sh
drawium update
```

For older versions, run the install command once to get the new subcommand.

## Uninstall

```sh
drawium uninstall
```

Uninstalling preserves drawings, settings, shape libraries, and recovery data. Older releases can use the [uninstall script](uninstall.sh).
