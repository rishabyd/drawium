interface DrawiumDoc {
  path: string;
  canonicalPath: string;
  name: string;
  content: string;
  hash: string;
  size: number;
}

interface DrawiumRecovery {
  tabId: string;
  content: string;
  sourcePath: string | null;
  canonicalPath: string | null;
  sourceHash: string | null;
  savedAt: number;
}

interface DrawiumSessionTab {
  id: string;
  path: string | null;
  title: string;
}

interface DrawiumSession {
  tabs: DrawiumSessionTab[];
  activeTabId: string | null;
}

interface DrawiumSaveMeta {
  path: string;
  canonicalPath: string;
  name: string;
  hash: string;
  size: number;
}

interface DrawiumInitResult {
  docs: DrawiumDoc[];
  openErrors: string[];
  session: {
    tabs: (DrawiumSessionTab & { canonicalPath: string | null })[];
    activeTabId: string | null;
  };
  recoveries: DrawiumRecovery[];
  recent: string[];
  settings: import("../settings").DrawiumSettings;
  appVersion: string;
  presentation: boolean;
}

type DrawiumUpdateResult = { ok: true; latestVersion: string; updateAvailable: boolean } | { ok: false; error: string };

interface DrawiumSaveResult {
  ok: boolean;
  cancelled?: boolean;
  meta?: DrawiumSaveMeta;
  recent?: string[];
  error?: string;
  conflict?: boolean;
}

interface DrawiumHost {
  init(): Promise<DrawiumInitResult>;
  openPath(filePath: string, remember?: boolean): Promise<{ ok: boolean; doc?: DrawiumDoc; recent?: string[]; error?: string }>;
  openDialog(currentPath: string | null): Promise<{
    ok: boolean;
    cancelled?: boolean;
    docs?: DrawiumDoc[];
    errors?: string[];
    recent?: string[];
    error?: string;
  }>;
  save(payload: { tabId: string; path: string; content: string; expectedHash: string | null }): Promise<DrawiumSaveResult>;
  saveDialog(payload: {
    tabId: string;
    suggestedPath: string | null;
    suggestedName: string;
    content: string;
    otherPaths: string[];
  }): Promise<DrawiumSaveResult>;
  saveRecovery(payload: {
    tabId: string;
    content: string;
    sourcePath: string | null;
    sourceHash: string | null;
  }): Promise<{ ok: boolean }>;
  clearRecovery(tabId: string): Promise<{ ok: boolean }>;
  saveSession(session: DrawiumSession): Promise<{ ok: boolean; error?: string }>;
  saveSettings(settings: import("../settings").DrawiumSettings, disableTemporary?: boolean): Promise<{ ok: boolean; error?: string }>;
  checkForUpdates(): Promise<DrawiumUpdateResult>;
  installUpdate(): Promise<{ ok: true } | { ok: false; error: string }>;
  showTabMenu(tabId: string, path: string | null, canCloseOthers: boolean, x: number, y: number): void;
  setTitle(title: string): void;
  setThemeBg(theme: "light" | "dark"): void;
  minimize(): void;
  toggleMaximize(): void;
  setPresentation(enabled: boolean): void;
  requestClose(): void;
  forceQuit(): void;
  isMaximized(): Promise<boolean>;
  pathForFile(file: File): string;
  rendererReady(): void;
  onMcpStatus(callback: (temporary: boolean, error?: string) => void): () => void;
  onMcpRequest(callback: (request: import("../electron/mcp-schema").McpRequest) =>
    Promise<import("../electron/mcp-schema").McpReply>): () => void;
  onOpenRequested(callback: (path: string) => void): () => void;
  onMaximizedChanged(callback: (maximized: boolean) => void): () => void;
  onPresentationChanged(callback: (enabled: boolean) => void): () => void;
  onCloseOtherTabs(callback: (tabId: string) => void): () => void;
  onCloseRequested(callback: () => void): () => void;
}

interface Window {
  drawiumHost: DrawiumHost;
  drawiumWorkspace?: import("./editor-bridge").WorkspaceBridge;
  EXCALIDRAW_ASSET_PATH?: string;
}
