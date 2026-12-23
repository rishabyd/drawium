import { contextBridge, ipcRenderer } from "electron";

const api = {
  init: () => ipcRenderer.invoke("excali:init"),
  openPath: (filePath: string) => ipcRenderer.invoke("excali:open-path", filePath),
  openDialog: (currentPath: string | null) =>
    ipcRenderer.invoke("excali:dialog-open", currentPath),
  save: (payload: { path: string; content: string; expectedHash: string | null }) =>
    ipcRenderer.invoke("excali:save", payload),
  saveDialog: (payload: { suggestedPath: string | null; content: string }) =>
    ipcRenderer.invoke("excali:dialog-save", payload),
  saveRecovery: (payload: { content: string; sourcePath: string | null }) =>
    ipcRenderer.invoke("excali:recovery-save", payload),
  clearRecovery: () => ipcRenderer.invoke("excali:recovery-clear"),
  saveLibrary: (content: string) => ipcRenderer.invoke("excali:library-save", content),
  setTitle: (title: string) => ipcRenderer.send("excali:set-title", title),
  setThemeBg: (theme: "light" | "dark") => ipcRenderer.send("excali:set-theme", theme),
  minimize: () => ipcRenderer.send("excali:win-minimize"),
  toggleMaximize: () => ipcRenderer.send("excali:win-toggle-maximize"),
  requestClose: () => ipcRenderer.send("excali:win-close"),
  forceQuit: () => ipcRenderer.send("excali:win-force-quit"),
  isMaximized: () => ipcRenderer.invoke("excali:win-is-maximized") as Promise<boolean>,
  onMaximizedChanged: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) =>
      callback(maximized);
    ipcRenderer.on("excali:maximized", listener);
    return () => {
      ipcRenderer.removeListener("excali:maximized", listener);
    };
  },
  onCloseRequested: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("excali:close-requested", listener);
    return () => {
      ipcRenderer.removeListener("excali:close-requested", listener);
    };
  },
};

contextBridge.exposeInMainWorld("excaliHost", api);
