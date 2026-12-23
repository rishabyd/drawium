import { BrowserWindow, app, dialog, ipcMain, protocol } from "electron";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import {
  ConflictError,
  clearRecovery,
  isExcalidrawPath,
  loadLibrary,
  loadRecentFiles,
  loadRecovery,
  normalizeSavePath,
  pushRecentFile,
  readDocumentAsync,
  saveDocumentAsync,
  saveLibraryAsync,
  saveRecoveryAsync,
  xdgPaths,
} from "./fs";

// Register privileged offline protocol before app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "drawium",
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
  const existingFeatures = app.commandLine.getSwitchValue("enable-features");
  const feature = "WaylandUnscaledTouchpadScrolling";
  if (!existingFeatures.split(",").includes(feature)) {
    app.commandLine.appendSwitch(
      "enable-features",
      existingFeatures ? `${existingFeatures},${feature}` : feature,
    );
  }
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

function extractCliFile(argv: string[], workingDirectory = process.cwd()): string | null {
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg.startsWith("-") && arg.toLowerCase().endsWith(".excalidraw")) {
      return resolve(workingDirectory, arg);
    }
  }
  return null;
}

const initialCliPath = extractCliFile(process.argv);
let mainWindow: BrowserWindow | null = null;
let allowClose = false;
let rendererReady = false;
const pendingOpenPaths: string[] = [];

function formatError(err: unknown): { error: string; conflict?: boolean } {
  if (err instanceof ConflictError) {
    return { error: err.message, conflict: true };
  }
  return { error: err instanceof Error ? err.message : String(err) };
}

function registerProtocol(): void {
  const webRootPrefix = webRoot.endsWith(sep) ? webRoot : `${webRoot}${sep}`;
  protocol.handle("drawium", async (request) => {
    const url = new URL(request.url);
    const reqPath = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    const safeRel = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const target = resolve(webRoot, `.${safeRel.startsWith("/") ? safeRel : `/${safeRel}`}`);

    if (!target.startsWith(webRootPrefix)) {
      console.error(`[drawium-proto] 404 ${request.url} -> ${target}`);
      return new Response("Not found", { status: 404 });
    }

    let st;
    try {
      st = await stat(target);
    } catch {
      console.error(`[drawium-proto] 404 ${request.url} -> ${target}`);
      return new Response("Not found", { status: 404 });
    }
    if (!st.isFile()) {
      console.error(`[drawium-proto] 404 ${request.url} -> ${target}`);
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
        "default-src 'self' drawium:; script-src 'self' drawium: 'unsafe-inline' blob:; style-src 'self' drawium: 'unsafe-inline'; img-src 'self' drawium: data: blob:; font-src 'self' drawium: data:; worker-src 'self' drawium: blob:; connect-src 'self' drawium: blob: data:; frame-ancestors 'none';";
    }
    const buf = await readFile(target);
    return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
      status: 200,
      headers,
    });
  });
}

function registerIpc(): void {
  ipcMain.handle("drawium:init", async () => {
    let doc = null;
    let openError: string | null = null;
    if (initialCliPath) {
      try {
        doc = await readDocumentAsync(initialCliPath);
        pushRecentFile(paths, doc.path);
      } catch (err) {
        openError = `Open failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    return {
      doc,
      openError,
      recovery: loadRecovery(paths),
      recent: loadRecentFiles(paths),
      library: loadLibrary(paths),
    };
  });

  ipcMain.on("drawium:renderer-ready", () => {
    rendererReady = true;
    for (const path of pendingOpenPaths.splice(0)) {
      mainWindow?.webContents.send("drawium:open-requested", path);
    }
  });

  ipcMain.handle("drawium:open-path", async (_event, filePath: string) => {
    try {
      const doc = await readDocumentAsync(filePath);
      const recent = pushRecentFile(paths, doc.path);
      return { ok: true, doc, recent };
    } catch (err) {
      return { ok: false, ...formatError(err) };
    }
  });

  ipcMain.handle("drawium:dialog-open", async (_event, currentPath: string | null) => {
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
      const doc = await readDocumentAsync(result.filePaths[0]);
      const recent = pushRecentFile(paths, doc.path);
      return { ok: true, cancelled: false, doc, recent };
    } catch (err) {
      return { ok: false, cancelled: false, ...formatError(err) };
    }
  });

  ipcMain.handle(
    "drawium:save",
    async (_event, payload: { path: string; content: string; expectedHash: string | null }) => {
      try {
        if (!payload.expectedHash) {
          throw new ConflictError("The original drawing is unknown. Use Save As to save your edits.");
        }
        const meta = await saveDocumentAsync(
          payload.path,
          payload.content,
          payload.expectedHash,
          false,
        );
        const recent = pushRecentFile(paths, meta.path);
        clearRecovery(paths);
        return { ok: true, meta, recent };
      } catch (err) {
        return { ok: false, ...formatError(err) };
      }
    },
  );

  ipcMain.handle(
    "drawium:dialog-save",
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
        const meta = await saveDocumentAsync(normalized, payload.content, null, true);
        const recent = pushRecentFile(paths, meta.path);
        clearRecovery(paths);
        return { ok: true, cancelled: false, meta, recent };
      } catch (err) {
        return { ok: false, cancelled: false, ...formatError(err) };
      }
    },
  );

  ipcMain.handle(
    "drawium:recovery-save",
    async (_event, payload: { content: string; sourcePath: string | null; sourceHash: string | null }) => {
      try {
        await saveRecoveryAsync(paths, payload.content, payload.sourcePath, payload.sourceHash);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  );

  ipcMain.handle("drawium:recovery-clear", () => {
    return { ok: clearRecovery(paths) };
  });

  ipcMain.handle("drawium:library-save", async (_event, content: string) => {
    try {
      await saveLibraryAsync(paths, content);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.on("drawium:set-title", (_event, title: string) => {
    mainWindow?.setTitle(title);
  });

  ipcMain.on("drawium:set-theme", (_event, theme: "light" | "dark") => {
    mainWindow?.setBackgroundColor(theme === "dark" ? "#121212" : "#ffffff");
  });

  ipcMain.on("drawium:win-minimize", () => {
    mainWindow?.minimize();
  });

  ipcMain.on("drawium:win-toggle-maximize", () => {
    if (!mainWindow) {
      return;
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.on("drawium:win-close", () => {
    mainWindow?.close();
  });

  ipcMain.on("drawium:win-force-quit", () => {
    allowClose = true;
    mainWindow?.close();
  });

  ipcMain.handle("drawium:win-is-maximized", () => {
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
    title: "Untitled.excalidraw — Drawium",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) {
      rendererReady = false;
    }
    console.error(`[drawium] did-fail-load (${code}) ${description}: ${url}`);
  });
  mainWindow.webContents.on("preload-error", (_event, path, error) => {
    rendererReady = false;
    console.error(`[drawium] preload-error in ${path}:`, error);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    rendererReady = false;
    console.error("[drawium] render-process-gone:", details);
  });
  mainWindow.webContents.on("console-message", (details) => {
    if (details.level === "error" || details.level === "warning") {
      console.error(`[renderer:${details.level}] ${details.message}`);
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    if (process.env.DRAWIUM_DEVTOOLS === "1") {
      mainWindow?.webContents.openDevTools({ mode: "detach" });
    }
  });

  mainWindow.on("maximize", () => {
    mainWindow?.webContents.send("drawium:maximized", true);
  });
  mainWindow.on("unmaximize", () => {
    mainWindow?.webContents.send("drawium:maximized", false);
  });

  mainWindow.on("close", (event) => {
    if (!allowClose && rendererReady && mainWindow && !mainWindow.webContents.isCrashed()) {
      event.preventDefault();
      mainWindow.webContents.send("drawium:close-requested");
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Never navigate away to external URLs inside the app window.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("drawium://")) {
      event.preventDefault();
    }
  });

  void mainWindow.loadURL("drawium://app/");
}

app.setName("drawium");
const primaryInstance = app.requestSingleInstanceLock({ path: initialCliPath });
if (!primaryInstance) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, cwd, additionalData) => {
    const data = additionalData as { path?: string | null } | undefined;
    const path = data?.path ?? extractCliFile(argv, cwd);
    if (path) {
      if (rendererReady && mainWindow) {
        mainWindow.webContents.send("drawium:open-requested", path);
      } else {
        pendingOpenPaths.push(path);
      }
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    const dirs = resolveBuildDirs();
    webRoot = dirs.webRoot;
    preloadPath = dirs.preloadPath;
    if (!existsSync(join(webRoot, "index.html")) || !existsSync(preloadPath)) {
      console.error(`[drawium] Missing build artifacts: webRoot=${webRoot}, preload=${preloadPath}`);
    }
    if (process.env.DRAWIUM_GPU_INFO === "1") {
      app.on("gpu-info-update", () => {
        console.log("[drawium-gpu]", app.getGPUFeatureStatus());
      });
      void app.getGPUInfo("complete").catch(() => {});
    }
    registerProtocol();
    registerIpc();
    createWindow();
  });
}

app.on("window-all-closed", () => {
  app.quit();
});
