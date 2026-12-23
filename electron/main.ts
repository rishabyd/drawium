import { BrowserWindow, app, dialog, ipcMain, protocol } from "electron";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, normalize, resolve } from "node:path";
import {
  ConflictError,
  clearRecovery,
  isExcalidrawPath,
  loadLibrary,
  loadRecentFiles,
  loadRecovery,
  normalizeSavePath,
  pushRecentFile,
  readDocument,
  saveDocument,
  saveLibrary,
  saveRecovery,
  xdgPaths,
} from "./fs";

// Register privileged offline protocol before app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "excali",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// GPU acceleration & native Wayland on GNOME.
if (process.env.WAYLAND_DISPLAY || process.env.WAYLAND_SOCKET) {
  app.commandLine.appendSwitch("ozone-platform", "wayland");
}
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("ignore-gpu-blocklist");

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
};

const paths = xdgPaths();
const homeDir = process.env.HOME || ".";

// Do NOT rely on `__dirname` — Bun's bundler rewrites `__dirname` to the source directory
// rather than the compiled output directory (`build/electron`). Resolve dynamically at runtime.
function resolveBuildDirs(): { webRoot: string; preloadPath: string } {
  const appPath = app.getAppPath();
  const candidates = [
    join(appPath, "build"),
    resolve(appPath, ".."),
    appPath,
  ];
  for (const base of candidates) {
    const webRoot = join(base, "web");
    const preloadPath = join(base, "electron", "preload.cjs");
    if (existsSync(join(webRoot, "index.html")) && existsSync(preloadPath)) {
      return { webRoot, preloadPath };
    }
  }
  const fallbackBase = resolve(appPath, "..");
  return {
    webRoot: join(fallbackBase, "web"),
    preloadPath: join(fallbackBase, "electron", "preload.cjs"),
  };
}

let webRoot = "";
let preloadPath = "";

function extractCliFile(argv: string[]): string | null {
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg.startsWith("-") && arg.toLowerCase().endsWith(".excalidraw")) {
      return resolve(arg);
    }
  }
  return null;
}

const initialCliPath = extractCliFile(process.argv);
let mainWindow: BrowserWindow | null = null;
let allowClose = false;

function formatError(err: unknown): { error: string; conflict?: boolean } {
  if (err instanceof ConflictError) {
    return { error: err.message, conflict: true };
  }
  return { error: err instanceof Error ? err.message : String(err) };
}

function registerProtocol(): void {
  protocol.handle("excali", (request) => {
    const url = new URL(request.url);
    const reqPath = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    const safeRel = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const target = resolve(webRoot, `.${safeRel.startsWith("/") ? safeRel : `/${safeRel}`}`);

    if (!target.startsWith(webRoot) || !existsSync(target) || !statSync(target).isFile()) {
      console.error(`[excali-proto] 404 ${request.url} -> ${target}`);
      return new Response("Not found", { status: 404 });
    }

    const ext = extname(target).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control":
        ext === ".html" ? "no-store" : "public, max-age=31536000, immutable",
    };
    if (ext === ".html") {
      headers["Content-Security-Policy"] =
        "default-src 'self' excali:; script-src 'self' excali: 'unsafe-inline' blob:; style-src 'self' excali: 'unsafe-inline'; img-src 'self' excali: data: blob:; font-src 'self' excali: data:; worker-src 'self' excali: blob:; connect-src 'self' excali: blob: data:; frame-ancestors 'none';";
    }
    const buf = readFileSync(target);
    return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
      status: 200,
      headers,
    });
  });
}

function registerIpc(): void {
  ipcMain.handle("excali:init", () => {
    let doc = null;
    let openError: string | null = null;
    if (initialCliPath) {
      try {
        doc = readDocument(initialCliPath);
        pushRecentFile(paths, doc.path);
      } catch (err) {
        openError = `Open failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    return {
      doc,
      openError,
      recovery: doc ? null : loadRecovery(paths),
      recent: loadRecentFiles(paths),
      library: loadLibrary(paths),
    };
  });

  ipcMain.handle("excali:open-path", (_event, filePath: string) => {
    try {
      const doc = readDocument(filePath);
      const recent = pushRecentFile(paths, doc.path);
      return { ok: true, doc, recent };
    } catch (err) {
      return { ok: false, ...formatError(err) };
    }
  });

  ipcMain.handle("excali:dialog-open", async (_event, currentPath: string | null) => {
    const startDir =
      currentPath && existsSync(dirname(currentPath)) ? dirname(currentPath) : homeDir;
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, {
          title: "Open Excalidraw drawing",
          defaultPath: startDir,
          properties: ["openFile"],
          filters: [
            { name: "Excalidraw drawings", extensions: ["excalidraw"] },
            { name: "All files", extensions: ["*"] },
          ],
        })
      : await dialog.showOpenDialog({
          title: "Open Excalidraw drawing",
          defaultPath: startDir,
          properties: ["openFile"],
          filters: [
            { name: "Excalidraw drawings", extensions: ["excalidraw"] },
            { name: "All files", extensions: ["*"] },
          ],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: true, cancelled: true };
    }
    try {
      const doc = readDocument(result.filePaths[0]);
      const recent = pushRecentFile(paths, doc.path);
      return { ok: true, cancelled: false, doc, recent };
    } catch (err) {
      return { ok: false, cancelled: false, ...formatError(err) };
    }
  });

  ipcMain.handle(
    "excali:save",
    (_event, payload: { path: string; content: string; expectedHash: string | null }) => {
      try {
        const meta = saveDocument(payload.path, payload.content, payload.expectedHash, false);
        const recent = pushRecentFile(paths, meta.path);
        clearRecovery(paths);
        return { ok: true, meta, recent };
      } catch (err) {
        return { ok: false, ...formatError(err) };
      }
    },
  );

  ipcMain.handle(
    "excali:dialog-save",
    async (_event, payload: { suggestedPath: string | null; content: string }) => {
      const defaultPath =
        payload.suggestedPath && isExcalidrawPath(payload.suggestedPath)
          ? payload.suggestedPath
          : join(
              payload.suggestedPath && existsSync(dirname(payload.suggestedPath))
                ? dirname(payload.suggestedPath)
                : homeDir,
              payload.suggestedPath ? basename(payload.suggestedPath) : "Untitled.excalidraw",
            );
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, {
            title: "Save Excalidraw drawing",
            defaultPath,
            filters: [{ name: "Excalidraw drawings", extensions: ["excalidraw"] }],
          })
        : await dialog.showSaveDialog({
            title: "Save Excalidraw drawing",
            defaultPath,
            filters: [{ name: "Excalidraw drawings", extensions: ["excalidraw"] }],
          });
      if (result.canceled || !result.filePath) {
        return { ok: true, cancelled: true };
      }
      try {
        const selected = result.filePath;
        const normalized = normalizeSavePath(selected);
        if (!extname(selected) && normalized !== resolve(selected) && existsSync(normalized)) {
          return {
            ok: false,
            cancelled: false,
            conflict: true,
            error: "Choose the existing .excalidraw filename explicitly to replace it.",
          };
        }
        const meta = saveDocument(normalized, payload.content, null, true);
        const recent = pushRecentFile(paths, meta.path);
        clearRecovery(paths);
        return { ok: true, cancelled: false, meta, recent };
      } catch (err) {
        return { ok: false, cancelled: false, ...formatError(err) };
      }
    },
  );

  ipcMain.handle(
    "excali:recovery-save",
    (_event, payload: { content: string; sourcePath: string | null }) => {
      try {
        saveRecovery(paths, payload.content, payload.sourcePath);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  );

  ipcMain.handle("excali:recovery-clear", () => {
    clearRecovery(paths);
    return { ok: true };
  });

  ipcMain.handle("excali:library-save", (_event, content: string) => {
    try {
      saveLibrary(paths, content);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.on("excali:set-title", (_event, title: string) => {
    mainWindow?.setTitle(title);
  });

  ipcMain.on("excali:set-theme", (_event, theme: "light" | "dark") => {
    mainWindow?.setBackgroundColor(theme === "dark" ? "#121212" : "#ffffff");
  });

  ipcMain.on("excali:win-minimize", () => {
    mainWindow?.minimize();
  });

  ipcMain.on("excali:win-toggle-maximize", () => {
    if (!mainWindow) {
      return;
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.on("excali:win-close", () => {
    mainWindow?.close();
  });

  ipcMain.on("excali:win-force-quit", () => {
    allowClose = true;
    mainWindow?.close();
  });

  ipcMain.handle("excali:win-is-maximized", () => {
    return mainWindow?.isMaximized() ?? false;
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 640,
    minHeight: 420,
    frame: false,
    show: false,
    backgroundColor: "#121212",
    title: "Untitled.excalidraw — Excali",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error(`[excali] did-fail-load (${code}) ${description}: ${url}`);
  });
  mainWindow.webContents.on("preload-error", (_event, path, error) => {
    console.error(`[excali] preload-error in ${path}:`, error);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error("[excali] render-process-gone:", details);
  });
  mainWindow.webContents.on("console-message", (details) => {
    if (details.level === "error" || details.level === "warning") {
      console.error(`[renderer:${details.level}] ${details.message}`);
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    if (process.env.EXCALI_DEVTOOLS === "1") {
      mainWindow?.webContents.openDevTools({ mode: "detach" });
    }
  });

  mainWindow.on("maximize", () => {
    mainWindow?.webContents.send("excali:maximized", true);
  });
  mainWindow.on("unmaximize", () => {
    mainWindow?.webContents.send("excali:maximized", false);
  });

  mainWindow.on("close", (event) => {
    if (!allowClose && mainWindow) {
      event.preventDefault();
      mainWindow.webContents.send("excali:close-requested");
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Never navigate away to external URLs inside the app window.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("excali://")) {
      event.preventDefault();
    }
  });

  void mainWindow.loadURL("excali://app/");
}

app.setName("excali");
app.whenReady().then(() => {
  const dirs = resolveBuildDirs();
  webRoot = dirs.webRoot;
  preloadPath = dirs.preloadPath;
  if (!existsSync(join(webRoot, "index.html")) || !existsSync(preloadPath)) {
    console.error(`[excali] Missing build artifacts: webRoot=${webRoot}, preload=${preloadPath}`);
  }
  registerProtocol();
  registerIpc();
  createWindow();
});

app.on("window-all-closed", () => {
  app.quit();
});
