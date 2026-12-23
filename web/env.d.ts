interface ExcaliDoc {
  path: string;
  name: string;
  content: string;
  hash: string;
  size: number;
}

interface ExcaliRecovery {
  content: string;
  sourcePath: string | null;
  savedAt: number;
}

interface ExcaliSaveMeta {
  path: string;
  name: string;
  hash: string;
  size: number;
}

interface ExcaliInitResult {
  doc: ExcaliDoc | null;
  openError: string | null;
  recovery: ExcaliRecovery | null;
  recent: string[];
  library: string | null;
}

interface ExcaliHost {
  init(): Promise<ExcaliInitResult>;
  openPath(
    filePath: string,
  ): Promise<{ ok: boolean; doc?: ExcaliDoc; recent?: string[]; error?: string }>;
  openDialog(
    currentPath: string | null,
  ): Promise<{
    ok: boolean;
    cancelled?: boolean;
    doc?: ExcaliDoc;
    recent?: string[];
    error?: string;
  }>;
  save(payload: {
    path: string;
    content: string;
    expectedHash: string | null;
  }): Promise<{
    ok: boolean;
    meta?: ExcaliSaveMeta;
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
    meta?: ExcaliSaveMeta;
    recent?: string[];
    error?: string;
    conflict?: boolean;
  }>;
  saveRecovery(payload: {
    content: string;
    sourcePath: string | null;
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
  onMaximizedChanged(callback: (maximized: boolean) => void): () => void;
  onCloseRequested(callback: () => void): () => void;
}

interface Window {
  excaliHost: ExcaliHost;
  EXCALIDRAW_ASSET_PATH?: string;
}
