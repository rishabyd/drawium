import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, protocol, shell } from "electron";
import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { version } from "../package.json";
import {
  ConflictError,
  canonicalDocumentPath,
  canonicalSavePath,
  clearTabRecovery,
  isExcalidrawPath,
  loadRecentFiles,
  loadSession,
  loadSettings,
  loadTabRecoveries,
  normalizeSavePath,
  pushRecentFile,
  readDocumentAsync,
  saveDocumentAsync,
  saveSessionAsync,
  saveSettings,
  saveTabRecoveryAsync,
  validTabId,
  xdgPaths,
} from "./fs";
import type { McpReply, McpRequest } from "./mcp-schema";
import type { WorkspaceSession } from "./fs";
import type { DrawiumSettings } from "../settings";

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

function extractCliFiles(argv: string[], workingDirectory = process.cwd()): string[] {
  const files: string[] = [];
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg.startsWith("-") && arg.toLowerCase().endsWith(".excalidraw")) {
      files.push(resolve(workingDirectory, arg));
    }
  }
  return files;
}

const initialCliPaths = extractCliFiles(process.argv);
let mainWindow: BrowserWindow | null = null;
let allowClose = false;
let rendererReady = false;
let checkedUpdate: string | null = null;
let installingUpdate = false;
const pendingOpenPaths: string[] = [];

let mcpServer: import("node:http").Server | null = null;
let mcpQueue = Promise.resolve();
let mcpRequestId = 0;
const mcpPending = new Map<number, (reply: McpReply) => void>();

async function dispatchMcp(request: McpRequest): Promise<McpReply> {
  const contents = mainWindow?.webContents;
  if (!rendererReady || !contents || contents.isDestroyed() || contents.isCrashed()) {
    return { ok: false, error: "Drawium is still starting or its workspace is unavailable." };
  }
  if (mcpPending.size >= 16) return { ok: false, error: "Drawium is busy. Try again shortly." };

  const id = ++mcpRequestId;
  return new Promise((resolve) => {
    const finish = (reply: McpReply) => {
      clearTimeout(timeout);
      mcpPending.delete(id);
      resolve(reply);
    };
    const timeout = setTimeout(() => finish({ ok: false, error: "The workspace did not respond in time." }), 15_000);
    mcpPending.set(id, finish);
    try {
      contents.send("drawium:mcp-request", id, request);
    } catch (error) {
      finish({ ok: false, ...formatError(error) });
    }
  });
}

function queueMcp(operation: () => Promise<void>): Promise<void> {
  const result = mcpQueue.then(operation);
  mcpQueue = result.catch(() => {});
  return result;
}

function stopMcp(): void {
  const server = mcpServer;
  mcpServer = null;
  server?.close();
  server?.closeAllConnections();
  for (const finish of mcpPending.values()) {
    finish({ ok: false, error: "MCP access was disabled." });
  }
}

function reportMcpError(error: unknown): void {
  temporaryMcp = false;
  const message = `MCP unavailable: ${formatError(error).error} Retry in Settings or run drawium --enable-mcp.`;
  console.error("[drawium:mcp]", message);
  mainWindow?.webContents.send("drawium:mcp-status", false, message);
}

async function startMcp(): Promise<void> {
  if (mcpServer?.listening || !mainWindow) return;
  const { listenForMcp }: typeof import("./mcp-socket") = require(join(dirname(preloadPath), "mcp-socket.cjs"));
  const server = await listenForMcp(dispatchMcp);
  mcpServer = server;
  server.on("error", (error) => {
    if (mcpServer !== server) return;
    stopMcp();
    reportMcpError(error);
  });
  if (!mainWindow) stopMcp();
}

async function applyMcpSettings(persistent: boolean): Promise<void> {
  if (persistent) temporaryMcp = false;
  if (persistent || temporaryMcp) {
    await startMcp();
  } else {
    stopMcp();
  }
  mainWindow?.webContents.send("drawium:mcp-status", temporaryMcp);
}

function refreshMcp(requestTemporary = false): void {
  void queueMcp(async () => {
    if (requestTemporary) temporaryMcp = true;
    await applyMcpSettings(loadSettings(paths).mcpEnabled).catch(reportMcpError);
  });
}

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
    if (url.hostname !== "app") {
      return new Response("Not found", { status: 404 });
    }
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
        safeRel.startsWith("/chunks/") || safeRel.startsWith("/assets/")
          ? "public, max-age=31536000, immutable" : "no-store",
    };
    if (ext === ".html") {
      const editorFrame = target === join(webRoot, "editor.html");
      headers["Content-Security-Policy"] =
        "default-src 'self' drawium:; script-src 'self' drawium: 'unsafe-inline' blob:; style-src 'self' drawium: 'unsafe-inline'; img-src 'self' drawium: data: blob:; font-src 'self' drawium: data:; worker-src 'self' drawium: blob:; connect-src 'self' drawium: blob: data:; " +
        (editorFrame ? "frame-src 'self' drawium:; frame-ancestors 'self';" : "frame-src 'self'; frame-ancestors 'none';");
    }
    const buf = await readFile(target);
    return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
      status: 200,
      headers,
    });
  });
}

function registerIpc(): void {
  ipcMain.on("drawium:mcp-response", (event, id: number, reply: McpReply) => {
    if (event.senderFrame && event.senderFrame === mainWindow?.webContents.mainFrame) {
      mcpPending.get(id)?.(reply);
    }
  });

  ipcMain.handle("drawium:init", async () => {
    const docs = [];
    const openErrors = [];
    for (const path of initialCliPaths) {
      try {
        const doc = await readDocumentAsync(path);
        docs.push(doc);
        pushRecentFile(paths, doc.path);
      } catch (err) {
        openErrors.push(`Open failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const session = loadSession(paths);
    let recoveries: ReturnType<typeof loadTabRecoveries> = [];
    try {
      recoveries = loadTabRecoveries(paths);
    } catch (err) {
      openErrors.push(`Could not read recovery files: ${formatError(err).error}`);
    }
    return {
      docs,
      openErrors,
      session: {
        ...session,
        tabs: session.tabs.map((tab) => ({
          ...tab,
          canonicalPath: tab.path ? canonicalDocumentPath(tab.path) : null,
        })),
      },
      recoveries: recoveries.map((item) => ({
        ...item,
        canonicalPath: item.sourcePath ? canonicalDocumentPath(item.sourcePath) : null,
      })),
      recent: loadRecentFiles(paths),
      settings: loadSettings(paths),
      appVersion: app.isPackaged ? app.getVersion() : version,
      presentation: mainWindow?.isFullScreen() ?? false,
    };
  });

  ipcMain.handle("drawium:check-for-updates", async (event): Promise<DrawiumUpdateResult> => {
    if (!event.senderFrame || event.senderFrame !== mainWindow?.webContents.mainFrame) {
      return { ok: false, error: "Invalid update check sender" };
    }
    checkedUpdate = null;
    try {
      const repo = releaseRepo();
      if (!/^[\w-]+\/[\w.-]+$/.test(repo) || repo.endsWith("/.") || repo.endsWith("/..")) {
        throw new Error("Invalid release repository");
      }
      const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);

      const release = await response.json() as { tag_name?: unknown };
      const latestVersion = typeof release?.tag_name === "string" ? release.tag_name.replace(/^v/, "") : "";
      const installedVersion = app.isPackaged ? app.getVersion() : version;
      if (!/^\d+\.\d+\.\d+$/.test(latestVersion)) throw new Error("GitHub returned an invalid release version");
      const latest = latestVersion.split(".").map(Number);
      const installed = installedVersion.split(".").map(Number);
      const differingPart = latest.findIndex((part, index) => part !== installed[index]);
      const updateAvailable = differingPart >= 0 && latest[differingPart] > installed[differingPart];
      if (updateAvailable) {
        if (!app.isPackaged || !existsSync(join(dirname(process.execPath), "update.sh"))) {
          return { ok: false, error: `Drawium ${latestVersion} is available. Automatic updates require an installed release.` };
        }
        checkedUpdate = latestVersion;
      }
      return { ok: true, latestVersion, updateAvailable };
    } catch (error) {
      return { ok: false, error: formatError(error).error };
    }
  });

  ipcMain.handle("drawium:install-update", async (event): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!event.senderFrame || event.senderFrame !== mainWindow?.webContents.mainFrame ||
        !app.isPackaged || !checkedUpdate || installingUpdate) {
      return { ok: false, error: "Check for updates before installing an update." };
    }
    const installDir = dirname(process.execPath);
    const target = checkedUpdate;
    checkedUpdate = null;
    installingUpdate = true;
    try {
      // Keep the single-instance lock while the installer replaces the app.
      await promisify(execFile)("sh", [join(installDir, "update.sh"), "--version", target], {
        env: packagedCommandEnv(installDir),
      });
      app.relaunch({
        execPath: process.execPath,
        args: [...(temporaryMcp ? ["--enable-mcp"] : []), ...pendingOpenPaths],
      });
      allowClose = true;
      setImmediate(() => app.quit());
      return { ok: true };
    } catch (error) {
      const details = (error as { stderr?: string }).stderr;
      const message = details?.split(/\r?\n/).findLast((line) => line.startsWith("Error:"));
      return { ok: false, error: message ?? "The installer failed. Check your connection and try again." };
    } finally {
      installingUpdate = false;
      if (!allowClose && rendererReady) {
        for (const path of pendingOpenPaths.splice(0)) mainWindow?.webContents.send("drawium:open-requested", path);
      }
    }
  });

  ipcMain.on("drawium:tab-menu", (event, tabId: string, path: string | null, canCloseOthers: boolean, x: number, y: number) => {
    const window = mainWindow;
    if (!window || !event.senderFrame || event.senderFrame !== window.webContents.mainFrame ||
        !validTabId(tabId) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const file = typeof path === "string" && isAbsolute(path) && isExcalidrawPath(path) ? path : null;
    const menu = Menu.buildFromTemplate([
      { label: "Show in File Manager", enabled: Boolean(file), click: () => { if (file) shell.showItemInFolder(file); } },
      { label: "Copy File Path", enabled: Boolean(file), click: () => { if (file) clipboard.writeText(file); } },
      { type: "separator" },
      {
        label: "Close Other Tabs",
        enabled: canCloseOthers === true,
        click: () => {
          if (!window.isDestroyed()) window.webContents.send("drawium:close-other-tabs", tabId);
        },
      },
    ]);
    const zoom = window.webContents.getZoomFactor();
    menu.popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom) });
  });

  ipcMain.handle("drawium:session-save", async (_event, session: WorkspaceSession) => {
    try {
      await saveSessionAsync(paths, session);
      return { ok: true };
    } catch (err) {
      return { ok: false, ...formatError(err) };
    }
  });

  ipcMain.handle("drawium:settings-save", async (event, settings: DrawiumSettings, disableTemporary: boolean) => {
    if (!event.senderFrame || event.senderFrame !== mainWindow?.webContents.mainFrame) {
      return { ok: false, error: "Invalid settings sender" };
    }
    try {
      await queueMcp(async () => {
        await saveSettings(paths, settings);
        if (!event.sender.isDestroyed()) event.sender.setZoomFactor(settings.appScale / 100);
        if (disableTemporary) temporaryMcp = false;
        await applyMcpSettings(settings.mcpEnabled).catch(reportMcpError);
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, ...formatError(err) };
    }
  });

  ipcMain.on("drawium:renderer-ready", () => {
    rendererReady = true;
    refreshMcp();
    for (const path of pendingOpenPaths.splice(0)) {
      mainWindow?.webContents.send("drawium:open-requested", path);
    }
  });

  ipcMain.handle("drawium:open-path", async (_event, filePath: string, remember = true) => {
    try {
      const doc = await readDocumentAsync(filePath);
      const recent = remember ? pushRecentFile(paths, doc.path) : undefined;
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
          properties: ["openFile", "multiSelections"],
          filters: [
            { name: "Excalidraw drawings", extensions: ["excalidraw"] },
            { name: "All files", extensions: ["*"] },
          ],
        })
      : await dialog.showOpenDialog({
          title: "Open Excalidraw drawing",
          defaultPath: startDir,
          properties: ["openFile", "multiSelections"],
          filters: [
            { name: "Excalidraw drawings", extensions: ["excalidraw"] },
            { name: "All files", extensions: ["*"] },
          ],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: true, cancelled: true };
    }
    const docs = [];
    const errors = [];
    for (const path of result.filePaths) {
      try {
        const doc = await readDocumentAsync(path);
        docs.push(doc);
        pushRecentFile(paths, doc.path);
      } catch (err) {
        errors.push(`${basename(path)}: ${formatError(err).error}`);
      }
    }
    return { ok: true, cancelled: false, docs, errors, recent: loadRecentFiles(paths) };
  });

  ipcMain.handle(
    "drawium:save",
    async (_event, payload: { tabId: string; path: string; content: string; expectedHash: string | null }) => {
      try {
        if (!validTabId(payload.tabId)) {
          throw new Error("Invalid drawing tab");
        }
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
        clearTabRecovery(paths, payload.tabId);
        return { ok: true, meta, recent };
      } catch (err) {
        return { ok: false, ...formatError(err) };
      }
    },
  );

  ipcMain.handle(
    "drawium:dialog-save",
    async (_event, payload: { tabId: string; suggestedPath: string | null; suggestedName: string; content: string; otherPaths: string[] }) => {
      if (!validTabId(payload.tabId)) {
        return { ok: false, error: "Invalid drawing tab" };
      }
      const defaultPath =
        payload.suggestedPath && isExcalidrawPath(payload.suggestedPath)
          ? payload.suggestedPath
          : join(
              payload.suggestedPath && existsSync(dirname(payload.suggestedPath))
                ? dirname(payload.suggestedPath)
                : homeDir,
              payload.suggestedPath ? basename(payload.suggestedPath) : basename(payload.suggestedName || "Untitled.excalidraw"),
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
        if (payload.otherPaths.includes(canonicalSavePath(normalized))) {
          throw new ConflictError("That drawing is already open in another tab.");
        }
        const meta = await saveDocumentAsync(normalized, payload.content, null, true);
        const recent = pushRecentFile(paths, meta.path);
        clearTabRecovery(paths, payload.tabId);
        return { ok: true, cancelled: false, meta, recent };
      } catch (err) {
        return { ok: false, cancelled: false, ...formatError(err) };
      }
    },
  );

  ipcMain.handle(
    "drawium:recovery-save",
    async (_event, payload: { tabId: string; content: string; sourcePath: string | null; sourceHash: string | null }) => {
      try {
        await saveTabRecoveryAsync(paths, payload.tabId, payload.content, payload.sourcePath, payload.sourceHash);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  );

  ipcMain.handle("drawium:recovery-clear", (_event, tabId: string) => {
    try {
      return { ok: clearTabRecovery(paths, tabId) };
    } catch (err) {
      return { ok: false, ...formatError(err) };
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

  ipcMain.on("drawium:presentation-set", (event, enabled: boolean) => {
    if (mainWindow && event.senderFrame && event.senderFrame === mainWindow.webContents.mainFrame && typeof enabled === "boolean") {
      mainWindow.setFullScreen(enabled);
    }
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
      zoomFactor: loadSettings(paths).appScale / 100,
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

  mainWindow.on("enter-full-screen", () => mainWindow?.webContents.send("drawium:presentation-changed", true));
  mainWindow.on("leave-full-screen", () => mainWindow?.webContents.send("drawium:presentation-changed", false));

  mainWindow.on("close", (event) => {
    if (installingUpdate) {
      event.preventDefault();
      return;
    }
    if (!allowClose && rendererReady && mainWindow && !mainWindow.webContents.isCrashed()) {
      event.preventDefault();
      mainWindow.webContents.send("drawium:close-requested");
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
    rendererReady = false;
    for (const finish of mcpPending.values()) {
      finish({ ok: false, error: "The Drawium window closed." });
    }
  });

  // Never navigate away to external URLs inside the app window.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-frame-navigate", (event) => {
    const url = new URL(event.url);
    const isLocal = url.protocol === "drawium:" && url.hostname === "app";
    const isInline = url.href === "about:blank" || url.href === "about:srcdoc";
    if (event.isMainFrame || (!isLocal && !isInline)) {
      event.preventDefault();
    }
  });

  void mainWindow.loadURL("drawium://app/");
}

function releaseRepo(): string {
  return (process.env.DRAWIUM_REPO ?? process.env.DRAWIUM_INSTALLED_REPO) || "rishabyd/drawium";
}

function packagedCommandEnv(installDir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    XDG_DATA_HOME: process.env.DRAWIUM_INSTALLED_DATA_HOME ?? process.env.XDG_DATA_HOME,
    DRAWIUM_REPO: releaseRepo(),
    DRAWIUM_INSTALL_DIR: installDir,
    DRAWIUM_CURRENT_VERSION: app.getVersion(),
  };
}

function runPackagedCommand(command: "update" | "uninstall" | "file-icon"): number {
  if (!app.isPackaged) {
    console.error(`[drawium] ${command} is available in the packaged app.`);
    return 1;
  }
  const installDir = dirname(process.execPath);
  const script = join(installDir, `${command}.sh`);
  const args = command === "update" ? [script, "update"] : [script];
  const result = spawnSync("sh", args, {
    stdio: "inherit",
    env: packagedCommandEnv(installDir),
  });
  if (result.error) {
    console.error(`[drawium] ${result.error.message}`);
  }
  return result.status ?? 1;
}

app.setName("drawium");
const command = process.argv[app.isPackaged ? 1 : 2];
let temporaryMcp = process.argv.slice(app.isPackaged ? 1 : 2).includes("--enable-mcp");
const hasWayland = Boolean(process.env.WAYLAND_DISPLAY || process.env.WAYLAND_SOCKET ||
  process.env.XDG_SESSION_TYPE === "wayland");
if (command === "-h" || command === "--help") {
  console.log(`Usage: drawium [file.excalidraw ...]
       drawium <command>

Commands
  update       Install the latest release
  uninstall    Remove Drawium and keep user data
  file-icon    Install the Excalidraw document icon
  mcp          Run the local MCP server over stdio

Options
  --enable-mcp   Allow MCP for this session (use Settings for automatic startup)
  -h, --help     Show this help
  -v, --version  Show the Drawium version`);
  app.exit(0);
} else if (command === "-v" || command === "--version") {
  console.log(app.isPackaged ? app.getVersion() : version);
  app.exit(0);
} else if (command === "update" || command === "uninstall" || command === "file-icon") {
  if (process.argv.length !== (app.isPackaged ? 2 : 3)) {
    console.error(`Usage: drawium ${command}`);
    app.exit(1);
  } else if (command !== "file-icon" && !app.requestSingleInstanceLock({ paths: initialCliPaths })) {
    console.error(`[drawium] Quit Drawium before running drawium ${command}.`);
    app.exit(1);
  } else {
    app.exit(runPackagedCommand(command));
  }
} else if (command === "mcp") {
  if (process.argv.length !== (app.isPackaged ? 2 : 3)) {
    console.error("Usage: drawium mcp");
    app.exit(1);
  } else {
    const script = join(dirname(resolveBuildDirs().preloadPath), "mcp-server.cjs");
    try {
      // Replace the GUI launcher so the client owns the server process directly.
      if (!process.execve) throw new Error("The bundled Node runtime is missing process.execve.");
      process.execve(process.execPath, [process.execPath, script], {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
      });
      throw new Error("Could not start the MCP server.");
    } catch (error) {
      console.error("[drawium:mcp]", formatError(error).error);
      app.exit(1);
    }
  }
} else if (!hasWayland) {
  console.error("[drawium] Open Drawium from a Wayland session.");
  app.exit(1);
} else if (!app.requestSingleInstanceLock({ paths: initialCliPaths, enableMcp: temporaryMcp })) {
  app.quit();
} else {
  app.commandLine.appendSwitch("ozone-platform", "wayland");
  app.on("second-instance", (_event, argv, cwd, additionalData) => {
    const data = additionalData as { paths?: string[]; enableMcp?: boolean } | undefined;
    if (data?.enableMcp) {
      if (rendererReady) refreshMcp(true);
      else temporaryMcp = true;
    }
    const files = Array.isArray(data?.paths)
      ? data.paths.filter((path) => typeof path === "string" && isExcalidrawPath(path))
      : extractCliFiles(argv, cwd);
    for (const path of files) {
      if (rendererReady && mainWindow && !installingUpdate && !allowClose) {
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
    Menu.setApplicationMenu(null);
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
    app.once("will-quit", stopMcp);
  });
}

app.on("window-all-closed", () => {
  app.quit();
});
