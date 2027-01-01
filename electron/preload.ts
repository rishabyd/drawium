import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { McpReply, McpRequest } from "./mcp-schema";
import type { DrawiumSettings } from "../settings";

const api = {
  init: () => ipcRenderer.invoke("drawium:init"),
  openPath: (filePath: string, remember = true) => ipcRenderer.invoke("drawium:open-path", filePath, remember),
  openDialog: (currentPath: string | null) =>
    ipcRenderer.invoke("drawium:dialog-open", currentPath),
  save: (payload: { tabId: string; path: string; content: string; expectedHash: string | null }) =>
    ipcRenderer.invoke("drawium:save", payload),
  saveDialog: (payload: { tabId: string; suggestedPath: string | null; suggestedName: string; content: string; otherPaths: string[] }) =>
    ipcRenderer.invoke("drawium:dialog-save", payload),
  saveRecovery: (payload: { tabId: string; content: string; sourcePath: string | null; sourceHash: string | null }) =>
    ipcRenderer.invoke("drawium:recovery-save", payload),
  clearRecovery: (tabId: string) => ipcRenderer.invoke("drawium:recovery-clear", tabId),
  saveSession: (session: { tabs: { id: string; path: string | null; title: string }[]; activeTabId: string | null }) =>
    ipcRenderer.invoke("drawium:session-save", session),
  saveSettings: (settings: DrawiumSettings, disableTemporary = false) =>
    ipcRenderer.invoke("drawium:settings-save", settings, disableTemporary),
  checkForUpdates: () => ipcRenderer.invoke("drawium:check-for-updates"),
  copyUpdateCommand: () => ipcRenderer.send("drawium:copy-update-command"),
  showTabMenu: (tabId: string, path: string | null, canCloseOthers: boolean, x: number, y: number) =>
    ipcRenderer.send("drawium:tab-menu", tabId, path, canCloseOthers, x, y),
  setTitle: (title: string) => ipcRenderer.send("drawium:set-title", title),
  setThemeBg: (theme: "light" | "dark") => ipcRenderer.send("drawium:set-theme", theme),
  minimize: () => ipcRenderer.send("drawium:win-minimize"),
  toggleMaximize: () => ipcRenderer.send("drawium:win-toggle-maximize"),
  setPresentation: (enabled: boolean) => ipcRenderer.send("drawium:presentation-set", enabled),
  requestClose: () => ipcRenderer.send("drawium:win-close"),
  forceQuit: () => ipcRenderer.send("drawium:win-force-quit"),
  isMaximized: () => ipcRenderer.invoke("drawium:win-is-maximized") as Promise<boolean>,
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  rendererReady: () => ipcRenderer.send("drawium:renderer-ready"),
  onMcpStatus: (callback: (temporary: boolean, error?: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, temporary: boolean, error?: string) => callback(temporary, error);
    ipcRenderer.on("drawium:mcp-status", listener);
    return () => ipcRenderer.removeListener("drawium:mcp-status", listener);
  },
  onMcpRequest: (callback: (request: McpRequest) => Promise<McpReply>) => {
    const listener = (_event: Electron.IpcRendererEvent, id: number, request: McpRequest) => {
      void callback(request).then((reply) => ipcRenderer.send("drawium:mcp-response", id, reply))
        .catch((error) => ipcRenderer.send("drawium:mcp-response", id, { ok: false, error: String(error) }));
    };
    ipcRenderer.on("drawium:mcp-request", listener);
    return () => ipcRenderer.removeListener("drawium:mcp-request", listener);
  },
  onOpenRequested: (callback: (path: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string) => callback(path);
    ipcRenderer.on("drawium:open-requested", listener);
    return () => ipcRenderer.removeListener("drawium:open-requested", listener);
  },
  onMaximizedChanged: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) =>
      callback(maximized);
    ipcRenderer.on("drawium:maximized", listener);
    return () => {
      ipcRenderer.removeListener("drawium:maximized", listener);
    };
  },
  onPresentationChanged: (callback: (enabled: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, enabled: boolean) => callback(enabled);
    ipcRenderer.on("drawium:presentation-changed", listener);
    return () => ipcRenderer.removeListener("drawium:presentation-changed", listener);
  },
  onCloseOtherTabs: (callback: (tabId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, tabId: string) => callback(tabId);
    ipcRenderer.on("drawium:close-other-tabs", listener);
    return () => ipcRenderer.removeListener("drawium:close-other-tabs", listener);
  },
  onCloseRequested: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("drawium:close-requested", listener);
    return () => {
      ipcRenderer.removeListener("drawium:close-requested", listener);
    };
  },
};

contextBridge.exposeInMainWorld("drawiumHost", api);
