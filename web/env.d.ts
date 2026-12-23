interface DrawiumDoc {
  path: string;
  name: string;
  content: string;
  hash: string;
  size: number;
}

interface DrawiumRecovery {
  content: string;
  sourcePath: string | null;
  sourceHash: string | null;
  savedAt: number;
}

interface DrawiumSaveMeta {
  path: string;
  name: string;
  hash: string;
  size: number;
}

interface DrawiumInitResult {
  doc: DrawiumDoc | null;
  openError: string | null;
  recovery: DrawiumRecovery | null;
  recent: string[];
  library: string | null;
}

interface DrawiumHost {
  init(): Promise<DrawiumInitResult>;
  openPath(
    filePath: string,
  ): Promise<{ ok: boolean; doc?: DrawiumDoc; recent?: string[]; error?: string }>;
  openDialog(
    currentPath: string | null,
  ): Promise<{
    ok: boolean;
    cancelled?: boolean;
    doc?: DrawiumDoc;
    recent?: string[];
    error?: string;
  }>;
  save(payload: {
    path: string;
    content: string;
    expectedHash: string | null;
  }): Promise<{
    ok: boolean;
    meta?: DrawiumSaveMeta;
    recent?: string[];
    error?: string;
    conflict?: boolean;
  }>;
  saveDialog(payload: {
    suggestedPath: string | null;
    content: string;
  }): Promise<{
    ok: boolean;
    cancelled?: boolean;
    meta?: DrawiumSaveMeta;
    recent?: string[];
    error?: string;
    conflict?: boolean;
  }>;
  saveRecovery(payload: {
    content: string;
    sourcePath: string | null;
    sourceHash: string | null;
  }): Promise<{ ok: boolean }>;
  clearRecovery(): Promise<{ ok: boolean }>;
  saveLibrary(content: string): Promise<{ ok: boolean }>;
  setTitle(title: string): void;
  setThemeBg(theme: "light" | "dark"): void;
  minimize(): void;
  toggleMaximize(): void;
  requestClose(): void;
  forceQuit(): void;
  isMaximized(): Promise<boolean>;
  pathForFile(file: File): string;
  rendererReady(): void;
  onOpenRequested(callback: (path: string) => void): () => void;
  onMaximizedChanged(callback: (maximized: boolean) => void): () => void;
  onCloseRequested(callback: () => void): () => void;
}

interface Window {
  drawiumHost: DrawiumHost;
  EXCALIDRAW_ASSET_PATH?: string;
}
