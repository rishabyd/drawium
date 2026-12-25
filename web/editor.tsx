import { CaptureUpdateAction, Excalidraw, MainMenu, loadFromBlob, restore, restoreLibraryItems, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, LibraryItems } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import { createRoot } from "react-dom/client";
import { appendDiagram } from "./mcp-drawing";
import { captureDocument } from "./document-state";
import { shortcutAction } from "./editor-bridge";
import type { EditorHandle, Theme, WorkspaceAction } from "./editor-bridge";

const tabId = new URLSearchParams(location.search).get("tab") ?? "";
const bridge = window.parent.drawiumWorkspace;
const root = document.getElementById("root")!;

if (!bridge || !tabId || window.parent === window) {
  throw new Error("Drawing editor must be opened from Drawium's workspace");
}

let api: ExcalidrawImperativeAPI | null = null;
let interactive = false;
let pointerDown = false;
let editorReady = false;
let libraryVersion = 0;
let applyingLibrary = false;
let libraryQueue = Promise.resolve();
let updateRecent: ((paths: string[]) => void) | null = null;
let editorTheme: Theme;
let updateTheme: ((theme: Theme) => void) | null = null;
const replayedDrops = new WeakSet<DragEvent>();

function getSnapshot() {
  if (!api || !editorReady) {
    return null;
  }
  return captureDocument(api.getSceneElementsIncludingDeleted(), api.getAppState(), api.getFiles());
}

function libraryItems(content: string | null): LibraryItems {
  if (!content) {
    return [];
  }
  try {
    const parsed = JSON.parse(content);
    return restoreLibraryItems(parsed.libraryItems ?? parsed, "published");
  } catch {
    return [];
  }
}

const handle: EditorHandle = {
  read() {
    if (!api || !editorReady) {
      return null;
    }
    const elements = api.getSceneElementsIncludingDeleted();
    const appState = api.getAppState();
    const files = api.getFiles();
    return {
      content: serializeAsJSON(elements, appState, files, "local"),
      snapshot: captureDocument(elements, appState, files),
    };
  },
  snapshot: getSnapshot,
  addElements(shapes, follow) {
    if (!api || !editorReady) throw new Error("The drawing is still loading.");
    const state = api.getAppState();
    if (pointerDown || state.editingTextElement || state.editingLinearElement) {
      throw new Error("Finish the current edit before adding the next drawing step.");
    }
    const { elements, addedIds } = appendDiagram(api.getSceneElementsIncludingDeleted(), shapes);
    api.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    if (follow && interactive) {
      api.scrollToContent(elements.filter(({ isDeleted }) => !isDeleted), {
        fitToViewport: true, viewportZoomFactor: 0.8, animate: false,
      });
    }
    return addedIds;
  },
  focus() {
    if (interactive && editorReady) {
      api?.refresh();
      root.querySelector<HTMLElement>(".excalidraw")?.focus({ preventScroll: true });
    }
  },
  isInteracting: () => pointerDown,
  setInteractive(value) {
    if (interactive === value) {
      return;
    }
    interactive = value;
    if (!value) {
      (document.activeElement as HTMLElement | null)?.blur();
      pointerDown = false;
    }
    root.inert = !value;
  },
  setRecent(paths) {
    updateRecent?.(Array.from(paths));
  },
  setTheme(theme) {
    editorTheme = theme;
    updateTheme?.(theme);
  },
  async setLibrary(content, version) {
    if (libraryVersion >= version || !api || !editorReady) {
      return;
    }
    libraryQueue = libraryQueue.catch(() => {}).then(async () => {
      if (libraryVersion >= version || !api) {
        return;
      }
      applyingLibrary = true;
      try {
        await api.updateLibrary({ libraryItems: libraryItems(content), merge: false, openLibraryMenu: false });
        libraryVersion = version;
      } finally {
        applyingLibrary = false;
      }
    });
    await libraryQueue;
  },
};

const initial = bridge.connect(tabId, window, handle);
if (!initial) {
  throw new Error("Drawing tab is no longer available");
}
root.inert = !interactive;
libraryVersion = initial.libraryVersion;
editorTheme = initial.theme;

function send(action: WorkspaceAction) {
  bridge!.action(tabId, window, action);
}

function reportError(error: unknown) {
  bridge!.error(tabId, window, error instanceof Error ? error.message : String(error));
}

function parseScene(content: string) {
  const parsed = JSON.parse(content);
  if (parsed?.type !== "excalidraw" || !Array.isArray(parsed.elements)) {
    throw new Error("Expected an Excalidraw drawing");
  }
  return restore({ elements: parsed.elements, appState: parsed.appState ?? {}, files: parsed.files ?? {} }, null, null, {
    repairBindings: true,
  });
}

async function handleDrop(event: ReactDragEvent<HTMLElement>) {
  if (replayedDrops.has(event.nativeEvent)) {
    return;
  }
  const files = Array.from(event.dataTransfer.files);
  const file = files[0];
  if (!file || !interactive) {
    return;
  }
  const drawings = files.filter((item) => /\.excalidraw$/i.test(item.name));
  const embeddedImage = /\.(png|svg)$/i.test(file.name) || /image\/(png|svg\+xml)/.test(file.type);
  if (!drawings.length && !embeddedImage && file.type.startsWith("image/")) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (drawings.length) {
    for (const drawing of drawings) {
      try {
        const path = bridge!.pathForFile(tabId, window, drawing);
        if (path) {
          bridge!.openPath(tabId, window, path);
        } else {
          const content = await drawing.text();
          parseScene(content);
          bridge!.importDrawing(tabId, window, content, drawing.name);
        }
      } catch (error) {
        reportError(error);
      }
    }
    return;
  }
  // An exported PNG/SVG can carry an entire drawing. Open that scene in a new
  // tab; replay ordinary image and library drops to the original editor.
  const target = event.target;
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  const replay = new DragEvent("drop", {
    bubbles: true, cancelable: true, dataTransfer, clientX: event.clientX, clientY: event.clientY,
  });
  try {
    const imageType = /\.png$/i.test(file.name) ? "image/png"
      : /\.svg$/i.test(file.name) ? "image/svg+xml" : file.type;
    const input = imageType === file.type ? file : new File([file], file.name, { type: imageType });
    const scene = await loadFromBlob(input, null, null);
    bridge!.importDrawing(tabId, window, serializeAsJSON(scene.elements, scene.appState, scene.files, "local"));
  } catch {
    replayedDrops.add(replay);
    target.dispatchEvent(replay);
  }
}

function Editor() {
  const [recent, setRecent] = useState(initial!.recent);
  const [theme, setTheme] = useState(editorTheme);
  const [scene] = useState(() => initial!.content ? parseScene(initial!.content) : null);
  const [library] = useState(() => libraryItems(initial!.library));
  const snapshotTimer = useRef<number | null>(null);
  useEffect(() => {
    updateRecent = setRecent;
    updateTheme = setTheme;
    setTheme(editorTheme);
    const onKeyDown = (event: KeyboardEvent) => {
      const action = shortcutAction(event);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        if (interactive && !event.repeat) {
          send(action);
        }
      }
    };
    const onPointerDown = () => { pointerDown = true; };
    const onPointerUp = () => { pointerDown = false; };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("blur", onPointerUp);
    return () => {
      if (snapshotTimer.current !== null) {
        window.clearTimeout(snapshotTimer.current);
      }
      updateRecent = null;
      updateTheme = null;
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("blur", onPointerUp);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-shell-theme", theme);
  }, [theme]);

  return (
    <main className="drawium-editor" onDropCapture={(event) => void handleDrop(event)}>
      <Excalidraw
        excalidrawAPI={(value) => { api = value; }}
        theme={theme}
        initialData={{
          elements: scene?.elements,
          appState: scene?.appState,
          files: scene?.files,
          libraryItems: library,
          scrollToContent: Boolean(scene?.elements.length),
        }}
        onChange={(elements, appState, files) => {
          if (!editorReady) {
            editorReady = true;
            bridge!.change(tabId, window, captureDocument(elements, appState, files));
            return;
          }
          // Panning and drawing both fire onChange frequently. Batch dirty
          // checks while save and close still read the live editor directly.
          if (snapshotTimer.current === null) {
            snapshotTimer.current = window.setTimeout(() => {
              snapshotTimer.current = null;
              const snapshot = getSnapshot();
              if (snapshot) {
                bridge!.change(tabId, window, snapshot);
              }
            }, 100);
          }
        }}
        onLibraryChange={(items) => {
          if (!applyingLibrary) {
            const content = JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: items });
            libraryVersion = bridge!.libraryChanged(tabId, window, content, libraryVersion);
          }
        }}
        aiEnabled={false}
        autoFocus={false}
        handleKeyboardGlobally={false}
      >
        <MainMenu>
          <MainMenu.Item onSelect={() => send("new")} shortcut="Ctrl+T">New drawing</MainMenu.Item>
          <MainMenu.Item onSelect={() => send("open")} shortcut="Ctrl+O">Open…</MainMenu.Item>
          <MainMenu.Item onSelect={() => send("save")} shortcut="Ctrl+S">Save</MainMenu.Item>
          <MainMenu.Item onSelect={() => send("save-as")} shortcut="Ctrl+Shift+S">Save As…</MainMenu.Item>
          {recent.length > 0 && <>
            <MainMenu.Separator />
            <MainMenu.Group title="Recent drawings">
              {recent.slice(0, 6).map((path) => (
                <MainMenu.Item key={path} onSelect={() => bridge!.openPath(tabId, window, path)}>
                  {path.split("/").pop()}
                </MainMenu.Item>
              ))}
            </MainMenu.Group>
          </>}
          <MainMenu.Separator />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
          <MainMenu.Separator />
          <MainMenu.Item onSelect={() => send("settings")} shortcut="Ctrl+,">Settings…</MainMenu.Item>
          <MainMenu.Item onSelect={() => send("close")} shortcut="Ctrl+W">Close tab</MainMenu.Item>
          <MainMenu.Item onSelect={() => send("quit")}>Quit</MainMenu.Item>
        </MainMenu>
      </Excalidraw>
    </main>
  );
}

createRoot(root, {
  onUncaughtError(error) {
    bridge!.failed(tabId, window, error instanceof Error ? error.message : String(error));
  },
}).render(<Editor />);
