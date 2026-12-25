import type { McpRequest } from "../electron/mcp-schema";
import type { DocumentSnapshot } from "./document-state";

export type Theme = "light" | "dark";
export type WorkspaceAction = "new" | "open" | "save" | "save-as" | "close" | "quit" | "next-tab" | "previous-tab" | "settings";

export interface EditorData {
  content: string;
  snapshot: DocumentSnapshot;
}

export interface EditorHandle {
  read(): EditorData | null;
  snapshot(): DocumentSnapshot | null;
  addElements(elements: Extract<McpRequest, { tool: "add_elements" }>["elements"], follow: boolean): string[];
  focus(): void;
  isInteracting(): boolean;
  setInteractive(value: boolean): void;
  setTheme(theme: Theme): void;
  setRecent(paths: string[]): void;
  setLibrary(content: string | null, version: number): Promise<void>;
}

export interface EditorInitialData {
  content: string | null;
  theme: Theme;
  recent: string[];
  library: string | null;
  libraryVersion: number;
}

export interface WorkspaceBridge {
  connect(tabId: string, source: Window, handle: EditorHandle): EditorInitialData | null;
  change(tabId: string, source: Window, snapshot: DocumentSnapshot): void;
  action(tabId: string, source: Window, action: WorkspaceAction): void;
  openPath(tabId: string, source: Window, path: string): void;
  importDrawing(tabId: string, source: Window, content: string, title?: string): void;
  libraryChanged(tabId: string, source: Window, content: string, version: number): number;
  pathForFile(tabId: string, source: Window, file: File): string;
  error(tabId: string, source: Window, message: string): void;
  failed(tabId: string, source: Window, message: string): void;
}

export function shortcutAction(event: KeyboardEvent): WorkspaceAction | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) {
    return null;
  }
  switch (event.key.toLowerCase()) {
    case ",": return "settings";
    case "n":
    case "t": return "new";
    case "o": return "open";
    case "s": return event.shiftKey ? "save-as" : "save";
    case "w": return "close";
    case "q": return "quit";
    case "tab": return event.shiftKey ? "previous-tab" : "next-tab";
    case "pageup": return "previous-tab";
    case "pagedown": return "next-tab";
    default: return null;
  }
}
