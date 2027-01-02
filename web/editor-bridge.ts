import type { McpRequest } from "../electron/mcp-schema";
import type { DocumentSnapshot } from "./document-state";

export type Theme = "light" | "dark";
export type WorkspaceAction = "new" | "open" | "save" | "save-as" | "close" | "quit" | "next-tab" | "previous-tab" | "settings" | "presentation";

export interface EditorData {
  content: string;
  snapshot: DocumentSnapshot;
}

export interface EditorHandle {
  read(skipIfUnchanged?: DocumentSnapshot | null): EditorData | null;
  snapshot(): DocumentSnapshot | null;
  addElements(elements: Extract<McpRequest, { tool: "add_elements" }>["elements"], follow: boolean): string[];
  focus(): void;
  isInteracting(): boolean;
  setInteractive(value: boolean, visible: boolean): void;
  setPresentation(enabled: boolean): void;
  setTheme(theme: Theme): void;
  setRecent(paths: string[]): void;
}

export interface EditorInitialData {
  content: string | null;
  theme: Theme;
  presentation: boolean;
  recent: string[];
}

export interface WorkspaceBridge {
  connect(tabId: string, source: Window, handle: EditorHandle): EditorInitialData | null;
  change(tabId: string, source: Window, snapshot: DocumentSnapshot): void;
  action(tabId: string, source: Window, action: WorkspaceAction): void;
  openPath(tabId: string, source: Window, path: string): void;
  importDrawing(tabId: string, source: Window, content: string, title?: string): void;
  pathForFile(tabId: string, source: Window, file: File): string;
  error(tabId: string, source: Window, message: string): void;
  failed(tabId: string, source: Window, message: string): void;
}

export function shortcutAction(event: KeyboardEvent, presentation: boolean): WorkspaceAction | null {
  if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
      (event.key === "F11" || (presentation && event.key === "Escape"))) {
    return "presentation";
  }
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
