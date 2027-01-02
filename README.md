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

Run `drawium -h` for available commands or `drawium -v` for the installed version.

## File icon

To show the [official Excalidraw artwork](https://github.com/excalidraw/excalidraw/blob/530249037255868350dc5365b252ccddfa93e04d/public/favicon.svg) on `.excalidraw` files in your file manager, run:

```sh
drawium file-icon
```

This installs into the shared Linux icon theme used by GNOME and Plasma. From the checkout, run `sh scripts/file-icon.sh`.

## MCP

Drawium supports local MCP connections from OpenCode, Codex, and Claude Code.

Open **Settings** (`Ctrl+,`), set **MCP access** to **Enabled on startup**, and click **Save**. Access starts immediately and returns whenever Drawium opens. Choose **Disabled** and save to stop access immediately. Local agents with access can read and edit drawings, including unsaved changes.

### Set up with your agent

Paste this prompt into OpenCode, Codex, or Claude Code.

```text
Set up the local Drawium MCP server for this client. Check that
`drawium --help` lists both `mcp` and `--enable-mcp`. Find the absolute
path to Drawium with `command -v drawium` and use it in the commands
below in place of `drawium` after the double dash.

Use the setup for the client I'm running:
- OpenCode 2.x: opencode mcp add --global drawium -- drawium mcp
- OpenCode 1.x: Add a drawium entry under "mcp" in my OpenCode user
  config with "type": "local", "command": ["drawium", "mcp"], and
  "enabled": true. Use the absolute Drawium path in the command array.
- Codex: codex mcp add drawium --env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" -- drawium mcp
- Claude Code: claude mcp add --transport stdio --scope user drawium -- drawium mcp

Preserve my other MCP entries. If workspace access is off, enable it temporarily with
`drawium --enable-mcp` in my Wayland session if you can launch it there.
If you can't, tell me to run it in my desktop terminal. For Codex, if
XDG_RUNTIME_DIR is missing, ask me for its value from that terminal.

Check the registration with this client's MCP list command. If the
Drawium tools are available in this session, call list_tabs to verify
workspace access. If a restart or folder trust prompt is needed, tell
me how to finish and what you verified so far.
```

### Set up manually

For temporary access only, run this in your Wayland session:

```sh
drawium --enable-mcp
```

Keep Drawium open and register it once per client. Restarting your agent does not require registration again. The command above applies only until Drawium quits and does not change your saved preference.

#### OpenCode

For OpenCode 2.x, run:

```sh
opencode mcp add --global drawium -- drawium mcp
opencode mcp list
```

If the first list is empty, give OpenCode a moment to discover the tools and run it again.

For OpenCode 1.x, merge this into `~/.config/opencode/opencode.json`, then run `opencode mcp list`.

```json
{
  "mcp": {
    "drawium": {
      "type": "local",
      "command": ["drawium", "mcp"],
      "enabled": true
    }
  }
}
```

#### Codex

```sh
codex mcp add drawium --env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" -- drawium mcp
codex mcp list
```

The environment argument gives Codex the path to Drawium's local socket directory. Start a new Codex session and run `/mcp` to check that the Drawium tools are available.

#### Claude Code

```sh
claude mcp add --transport stdio --scope user drawium -- drawium mcp
claude mcp list
```

If Claude Code reports that the folder is untrusted, open `claude` in your project and confirm trust for that folder. Use `/mcp` from inside Claude Code to check the connection.

### Try it

Start a new client session and ask “Draw a login flow live in Drawium. Open a blank tab first, add a few elements at a time, and connect the boxes as you go.” Each drawing step appears in the same editable tab and has its own undo step.

If your client cannot find `drawium`, use the absolute path printed by `command -v drawium` in its server command.

| Tool | What it does |
| --- | --- |
| `list_tabs` | Lists the open tabs and identifies the active one. |
| `open_drawing` | Opens an absolute `.excalidraw` path or focuses its existing tab. |
| `get_scene` | Reads a tab's current drawing, including unsaved edits. |
| `start_drawing` | Opens an empty tab and returns the ID for a live drawing. |
| `add_elements` | Adds one step to that tab, with arrows that can attach to earlier shapes. |
| `create_drawing` | Opens a complete editable diagram in a new unsaved tab. |

The server uses a private local socket while access is enabled and Drawium is running. Drawium accepts basic [Excalidraw MCP](https://github.com/excalidraw/excalidraw-mcp) element JSON, including labeled shapes and arrow bindings. Set `fontFamily` to `3` on text or labels for monospace.

## Update

Open **Settings** (`Ctrl+,`) and select **Check for Updates**. If a new version is available, Drawium prompts you about unsaved drawings, installs the update, and restarts.

For older releases, quit Drawium and run:

```sh
drawium update
```

For older versions, run the install command once to get the new subcommand.

## Uninstall

```sh
drawium uninstall
```

Uninstalling preserves drawings, settings, and recovery data. Older releases can use the [uninstall script](uninstall.sh).
