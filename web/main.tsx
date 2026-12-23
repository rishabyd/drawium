import {
  Excalidraw,
  MainMenu,
  loadFromBlob,
  restore,
  restoreLibraryItems,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  LibraryItems,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import { createRoot } from "react-dom/client";
import { captureDocument, sameDocument } from "./document-state";
import type { DocumentSnapshot } from "./document-state";

type Scene = ReturnType<typeof restore>;
type SceneMode = "clean" | "recovered" | "imported";
type PendingAction =
  | { kind: "new" }
  | { kind: "open" }
  | { kind: "open-recent"; path: string }
  | { kind: "import"; scene: Scene }
  | { kind: "quit" };

const host = window.drawiumHost;

function baseName(filePath: string | null): string {
  return filePath?.split("/").pop() || "Untitled.excalidraw";
}

function parseSceneJson(raw: string): Scene {
  const parsed = JSON.parse(raw);
  if (parsed?.type !== "excalidraw" || !Array.isArray(parsed.elements)) {
    throw new Error("Expected an Excalidraw drawing");
  }
  return restore(
    {
      elements: parsed.elements ?? [],
      appState: parsed.appState ?? {},
      files: parsed.files ?? {},
    },
    null,
    null,
    { repairBindings: true },
  );
}

function readScene(api: ExcalidrawImperativeAPI) {
  const elements = api.getSceneElementsIncludingDeleted();
  const appState = api.getAppState();
  const files = api.getFiles();
  return { elements, appState, files, snapshot: captureDocument(elements, appState, files) };
}

function App() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const titleNameRef = useRef<HTMLSpanElement | null>(null);
  const dirtyDotRef = useRef<HTMLSpanElement | null>(null);
  const currentPathRef = useRef<string | null>(null);
  const currentHashRef = useRef<string | null>(null);
  const savedSnapshotRef = useRef<DocumentSnapshot | null>(null);
  const latestSnapshotRef = useRef<DocumentSnapshot | null>(null);
  const recoverySnapshotRef = useRef<DocumentSnapshot | null>(null);
  const recoveryGenerationRef = useRef(0);
  const recoveryWritingRef = useRef(false);
  const recoveryFailedRef = useRef(false);
  const recoveryBlockedRef = useRef(false);
  const dirtyRef = useRef(false);
  const pointerDownRef = useRef(false);
  const themeRef = useRef<"light" | "dark">("dark");
  const recoveryTimerRef = useRef<number | null>(null);
  const idleHandleRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const closeAfterBusyRef = useRef(false);
  const libraryTimerRef = useRef<number | null>(null);
  const pendingLibraryRef = useRef<LibraryItems | undefined>(undefined);
  const sceneIdRef = useRef(0);
  const initializedRef = useRef(false);
  const sceneModeRef = useRef<SceneMode>("clean");
  const replayedDropsRef = useRef(new WeakSet<DragEvent>());

  const [ready, setReady] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [recoveryPrompt, setRecoveryPrompt] = useState<DrawiumRecovery | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [incomingPaths, setIncomingPaths] = useState<string[]>([]);
  const [session, setSession] = useState<{ id: number; scene: Scene | null; library?: LibraryItems }>({
    id: 0,
    scene: null,
  });

  const syncTitle = useCallback(() => {
    const name = baseName(currentPathRef.current);
    const fullTitle = `${name}${dirtyRef.current ? " •" : ""} — Drawium`;
    if (document.title !== fullTitle) {
      document.title = fullTitle;
      host.setTitle(fullTitle);
    }
    if (titleNameRef.current && titleNameRef.current.textContent !== name) {
      titleNameRef.current.textContent = name;
    }
    dirtyDotRef.current?.classList.toggle("visible", dirtyRef.current);
  }, []);

  const syncTheme = useCallback((theme: "light" | "dark") => {
    if (themeRef.current === theme) {
      return;
    }
    themeRef.current = theme;
    document.documentElement.setAttribute("data-shell-theme", theme);
    rootRef.current?.setAttribute("data-shell-theme", theme);
    host.setThemeBg(theme);
  }, []);

  const showToast = useCallback((message: string, durationMs = 2600) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  const setOperationBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  }, []);

  const cancelRecoveryTimer = useCallback(() => {
    if (recoveryTimerRef.current !== null) {
      window.clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
    if (idleHandleRef.current !== null) {
      window.cancelIdleCallback(idleHandleRef.current);
      idleHandleRef.current = null;
    }
  }, []);

  const scheduleRecovery = useCallback(() => {
    cancelRecoveryTimer();
    if (!dirtyRef.current || busyRef.current || recoveryBlockedRef.current) {
      return;
    }
    const flush = async () => {
      if (!dirtyRef.current || busyRef.current || recoveryBlockedRef.current) {
        return;
      }
      if (pointerDownRef.current || recoveryWritingRef.current) {
        scheduleRecovery();
        return;
      }
      const api = apiRef.current;
      if (!api || !initializedRef.current) {
        return;
      }
      const { elements, appState, files, snapshot } = readScene(api);
      if (sameDocument(snapshot, recoverySnapshotRef.current)) {
        return;
      }
      const generation = recoveryGenerationRef.current;
      recoveryWritingRef.current = true;
      try {
        const result = await host.saveRecovery({
          content: serializeAsJSON(elements, appState, files, "local"),
          sourcePath: currentPathRef.current,
          sourceHash: currentHashRef.current,
        });
        if (generation === recoveryGenerationRef.current) {
          if (!result.ok) {
            throw new Error("Recovery write failed");
          }
          recoverySnapshotRef.current = snapshot;
          recoveryFailedRef.current = false;
        }
      } catch {
        if (generation === recoveryGenerationRef.current && !recoveryFailedRef.current) {
          recoveryFailedRef.current = true;
          showToast("Could not save crash recovery. Retrying…", 4000);
        }
      } finally {
        recoveryWritingRef.current = false;
        if (dirtyRef.current && !sameDocument(latestSnapshotRef.current, recoverySnapshotRef.current)) {
          scheduleRecovery();
        }
      }
    };
    recoveryTimerRef.current = window.setTimeout(() => {
      recoveryTimerRef.current = null;
      if ("requestIdleCallback" in window) {
        idleHandleRef.current = window.requestIdleCallback(() => {
          idleHandleRef.current = null;
          void flush();
        }, { timeout: 1000 });
      } else {
        void flush();
      }
    }, 2000);
  }, [cancelRecoveryTimer, showToast]);

  const clearSnapshot = useCallback(async () => {
    cancelRecoveryTimer();
    recoveryGenerationRef.current++;
    recoverySnapshotRef.current = null;
    recoveryFailedRef.current = false;
    const result = await host.clearRecovery();
    if (!result.ok) {
      throw new Error("Could not clear the recovery snapshot");
    }
  }, [cancelRecoveryTimer]);

  const trackSnapshot = useCallback((snapshot: DocumentSnapshot) => {
    const changed = !sameDocument(snapshot, latestSnapshotRef.current);
    latestSnapshotRef.current = snapshot;
    const wasDirty = dirtyRef.current;
    dirtyRef.current = !sameDocument(snapshot, savedSnapshotRef.current);
    if (wasDirty !== dirtyRef.current) {
      syncTitle();
    }
    if (dirtyRef.current && changed) {
      scheduleRecovery();
    } else if (wasDirty && !dirtyRef.current && !busyRef.current) {
      void clearSnapshot().catch(() => showToast("Could not clear the recovery snapshot", 4000));
    }
  }, [clearSnapshot, scheduleRecovery, showToast, syncTitle]);

  const mountScene = useCallback((scene: Scene | null, path: string | null, hash: string | null, mode: SceneMode) => {
    cancelRecoveryTimer();
    recoveryGenerationRef.current++;
    currentPathRef.current = path;
    currentHashRef.current = hash;
    savedSnapshotRef.current = null;
    latestSnapshotRef.current = null;
    recoverySnapshotRef.current = null;
    recoveryFailedRef.current = false;
    dirtyRef.current = mode !== "clean";
    sceneModeRef.current = mode;
    apiRef.current = null;
    initializedRef.current = false;
    setInitialized(false);
    setSession({ id: ++sceneIdRef.current, scene, library: pendingLibraryRef.current });
    syncTheme(scene?.appState.theme === "light" ? "light" : "dark");
    syncTitle();
  }, [cancelRecoveryTimer, syncTheme, syncTitle]);

  const handleChange = useCallback((
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => {
    syncTheme(appState.theme === "dark" ? "dark" : "light");
    const snapshot = captureDocument(elements, appState, files);
    if (!initializedRef.current) {
      initializedRef.current = true;
      setInitialized(true);
      latestSnapshotRef.current = snapshot;
      savedSnapshotRef.current = sceneModeRef.current === "clean" ? snapshot : null;
      recoverySnapshotRef.current = sceneModeRef.current === "recovered" ? snapshot : null;
      dirtyRef.current = sceneModeRef.current !== "clean";
      syncTitle();
      if (dirtyRef.current && sceneModeRef.current === "imported") {
        scheduleRecovery();
      }
      return;
    }
    trackSnapshot(snapshot);
  }, [scheduleRecovery, syncTheme, syncTitle, trackSnapshot]);

  const saveDocumentFlow = useCallback(async (saveAs: boolean) => {
    const api = apiRef.current;
    if (busyRef.current || !initializedRef.current || !api || recoveryBlockedRef.current || pendingAction) {
      return;
    }
    const { elements, appState, files, snapshot } = readScene(api);
    setOperationBusy(true);
    cancelRecoveryTimer();
    try {
      const content = serializeAsJSON(elements, appState, files, "local");
      // Legacy recovery snapshots have no original disk hash. Require the
      // native Save As dialog so overwriting any existing file is explicit.
      const result = !saveAs && currentPathRef.current && currentHashRef.current
        ? await host.save({ path: currentPathRef.current, content, expectedHash: currentHashRef.current })
        : await host.saveDialog({ suggestedPath: currentPathRef.current, content });
      if ("cancelled" in result && result.cancelled) {
        return;
      }
      if (!result.ok || !result.meta) {
        showToast(result.error ?? "Save failed", 4000);
        return;
      }
      currentPathRef.current = result.meta.path;
      currentHashRef.current = result.meta.hash;
      savedSnapshotRef.current = snapshot;
      if (result.recent) {
        setRecent(result.recent);
      }
      let recoveryCleared = true;
      try {
        await clearSnapshot();
      } catch {
        recoveryCleared = false;
      }
      trackSnapshot(readScene(api).snapshot);
      syncTitle();
      showToast(recoveryCleared ? "Drawing saved" : "Drawing saved, but recovery could not be cleared");
    } catch (err) {
      showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
    } finally {
      setOperationBusy(false);
      scheduleRecovery();
    }
  }, [cancelRecoveryTimer, clearSnapshot, pendingAction, scheduleRecovery, setOperationBusy, showToast, syncTitle, trackSnapshot]);

  const persistLibrary = useCallback(async () => {
    if (libraryTimerRef.current !== null) {
      window.clearTimeout(libraryTimerRef.current);
      libraryTimerRef.current = null;
    }
    const items = pendingLibraryRef.current;
    if (items) {
      const result = await host.saveLibrary(JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: items }));
      if (!result.ok) {
        showToast("Could not save the shape library", 4000);
      }
    }
  }, [showToast]);

  const handleLibraryChange = useCallback((items: LibraryItems) => {
    pendingLibraryRef.current = items;
    if (libraryTimerRef.current !== null) {
      window.clearTimeout(libraryTimerRef.current);
    }
    libraryTimerRef.current = window.setTimeout(() => {
      void persistLibrary().catch(() => showToast("Could not save the shape library", 4000));
    }, 500);
  }, [persistLibrary, showToast]);

  const runAction = useCallback(async (action: PendingAction) => {
    if (busyRef.current) {
      return;
    }
    setOperationBusy(true);
    cancelRecoveryTimer();
    let quitting = false;
    try {
      if (action.kind === "quit") {
        await persistLibrary().catch(() => showToast("Could not save the shape library", 4000));
        await clearSnapshot();
        quitting = true;
        host.forceQuit();
        return;
      }
      if (action.kind === "new" || action.kind === "import") {
        await clearSnapshot();
        mountScene(action.kind === "import" ? action.scene : null, null, null,
          action.kind === "import" ? "imported" : "clean");
        return;
      }
      const result = action.kind === "open"
        ? await host.openDialog(currentPathRef.current)
        : await host.openPath(action.path);
      if ("cancelled" in result && result.cancelled) {
        return;
      }
      if (!result.ok || !result.doc) {
        showToast(result.error ?? "Open failed", 4000);
        return;
      }
      const scene = parseSceneJson(result.doc.content);
      await clearSnapshot();
      mountScene(scene, result.doc.path, result.doc.hash, "clean");
      if (result.recent) {
        setRecent(result.recent);
      }
    } catch (err) {
      showToast(`Could not complete action: ${err instanceof Error ? err.message : String(err)}`, 4000);
    } finally {
      if (!quitting) {
        setOperationBusy(false);
        scheduleRecovery();
      }
    }
  }, [cancelRecoveryTimer, clearSnapshot, mountScene, persistLibrary, scheduleRecovery, setOperationBusy, showToast]);

  const requestAction = useCallback((action: PendingAction) => {
    if (busyRef.current) {
      if (action.kind === "quit") {
        closeAfterBusyRef.current = true;
      } else {
        showToast("Please wait for the current operation to finish");
      }
      return;
    }
    if (recoveryBlockedRef.current || !initializedRef.current) {
      if (action.kind === "quit") {
        host.forceQuit();
      }
      return;
    }
    if (pendingAction) {
      return;
    }
    if (apiRef.current) {
      trackSnapshot(readScene(apiRef.current).snapshot);
    }
    if (dirtyRef.current) {
      setPendingAction(action);
    } else {
      void runAction(action);
    }
  }, [pendingAction, runAction, showToast, trackSnapshot]);

  useEffect(() => {
    void host.isMaximized().then(setMaximized);
    const unsubMax = host.onMaximizedChanged(setMaximized);
    const unsubOpen = host.onOpenRequested((path) => setIncomingPaths((paths) => [...paths, path]));
    host.rendererReady();
    return () => {
      unsubMax();
      unsubOpen();
    };
  }, []);

  useEffect(() => host.onCloseRequested(() => requestAction({ kind: "quit" })), [requestAction]);

  useEffect(() => {
    if (!busy && closeAfterBusyRef.current) {
      closeAfterBusyRef.current = false;
      requestAction({ kind: "quit" });
    } else if (initialized && !busy && !pendingAction && !recoveryPrompt && incomingPaths.length > 0) {
      setIncomingPaths((paths) => paths.slice(1));
      requestAction({ kind: "open-recent", path: incomingPaths[0] });
    }
  }, [busy, incomingPaths, initialized, pendingAction, recoveryPrompt, requestAction]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await host.init();
        if (cancelled) {
          return;
        }
        setRecent(data.recent ?? []);
        if (data.library) {
          try {
            const parsed = JSON.parse(data.library);
            pendingLibraryRef.current = restoreLibraryItems(parsed.libraryItems ?? parsed, "published");
          } catch {
            // A corrupted library should not prevent startup.
          }
        }
        if (data.recovery) {
          recoveryBlockedRef.current = true;
          setRecoveryPrompt(data.recovery);
        }
        if (data.openError) {
          showToast(data.openError, 4500);
        }
        if (data.doc) {
          mountScene(parseSceneJson(data.doc.content), data.doc.path, data.doc.hash, "clean");
        } else {
          mountScene(null, null, null, "clean");
        }
      } catch (err) {
        showToast(`Startup failed: ${String(err)}`, 5000);
        mountScene(null, null, null, "clean");
      } finally {
        if (!cancelled) {
          setReady(true);
          window.requestAnimationFrame(syncTitle);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [mountScene, showToast, syncTitle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (!["s", "o", "n"].includes(key)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (key === "s") {
        void saveDocumentFlow(event.shiftKey);
      } else {
        requestAction({ kind: key === "o" ? "open" : "new" });
      }
    };
    const onPointerDown = () => { pointerDownRef.current = true; };
    const onPointerUp = () => { pointerDownRef.current = false; };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("blur", onPointerUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("blur", onPointerUp);
    };
  }, [requestAction, saveDocumentFlow]);

  const restoreRecovered = useCallback(() => {
    if (!recoveryPrompt) {
      return;
    }
    try {
      const scene = parseSceneJson(recoveryPrompt.content);
      recoveryBlockedRef.current = false;
      setRecoveryPrompt(null);
      mountScene(scene, recoveryPrompt.sourcePath, recoveryPrompt.sourceHash, "recovered");
      showToast("Recovered unsaved drawing");
    } catch {
      showToast("Failed to restore recovery snapshot", 4000);
    }
  }, [mountScene, recoveryPrompt, showToast]);

  const discardRecovered = useCallback(async () => {
    if (busyRef.current) {
      return;
    }
    setOperationBusy(true);
    try {
      await clearSnapshot();
      recoveryBlockedRef.current = false;
      setRecoveryPrompt(null);
    } catch {
      showToast("Could not discard the recovery snapshot", 4000);
    } finally {
      setOperationBusy(false);
    }
  }, [clearSnapshot, setOperationBusy, showToast]);

  const handleDrop = useCallback(async (event: ReactDragEvent<HTMLElement>) => {
    if (replayedDropsRef.current.has(event.nativeEvent)) {
      return;
    }
    const file = event.dataTransfer.files[0];
    if (!file) {
      return;
    }
    const drawing = /\.excalidraw$/i.test(file.name);
    const embeddedImage = /\.(png|svg)$/i.test(file.name) || /image\/(png|svg\+xml)/.test(file.type);
    if (!drawing && !embeddedImage && file.type.startsWith("image/")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (busyRef.current || recoveryBlockedRef.current || pendingAction) {
      return;
    }
    if (drawing) {
      try {
        const path = host.pathForFile(file);
        if (path) {
          requestAction({ kind: "open-recent", path });
        } else {
          setOperationBusy(true);
          let scene: Scene;
          try {
            scene = parseSceneJson(await file.text());
          } finally {
            setOperationBusy(false);
            scheduleRecovery();
          }
          requestAction({ kind: "import", scene });
        }
      } catch (err) {
        showToast(`Open failed: ${String(err)}`, 4000);
      }
      return;
    }
    // PNG/SVG exports may contain a complete embedded scene. Detect these
    // before allowing Excalidraw's internal drop handler to replace the canvas.
    const target = event.target;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    const replay = new DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer,
      clientX: event.clientX, clientY: event.clientY,
    });
    setOperationBusy(true);
    cancelRecoveryTimer();
    let imported: Scene | null = null;
    try {
      const imageType = /\.png$/i.test(file.name) ? "image/png"
        : /\.svg$/i.test(file.name) ? "image/svg+xml" : file.type;
      const input = imageType === file.type ? file : new File([file], file.name, { type: imageType });
      imported = await loadFromBlob(input, null, null);
    } catch {
      // Ordinary images and library JSON are handled by Excalidraw itself.
    } finally {
      setOperationBusy(false);
      scheduleRecovery();
    }
    if (imported) {
      requestAction({ kind: "import", scene: imported });
    } else {
      replayedDropsRef.current.add(replay);
      target.dispatchEvent(replay);
    }
  }, [cancelRecoveryTimer, pendingAction, requestAction, scheduleRecovery, setOperationBusy, showToast]);

  return (
    <div ref={rootRef} className="drawium-root" data-shell-theme={themeRef.current}>
      <header
        className="drawium-titlebar"
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest(".drawium-tb-controls")) {
            host.toggleMaximize();
          }
        }}
      >
        <div className="drawium-tb-left">
          <span className="drawium-brand-badge" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
              <path
                d="M3 13L5.2 7.5L11.5 2L14 4.5L8.5 10.8L3 13Z"
                stroke="#ffffff"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="drawium-brand-name">Drawium</span>
        </div>

        <div className="drawium-tb-center">
          <span ref={titleNameRef} className="drawium-doc-name">
            {baseName(currentPathRef.current)}
          </span>
          <span
            ref={dirtyDotRef}
            className={`drawium-dirty-dot${dirtyRef.current ? " visible" : ""}`}
            title="Unsaved changes"
          />
        </div>

        <div className="drawium-tb-controls">
          <button
            className="drawium-win-btn"
            aria-label="Minimize"
            title="Minimize"
            onClick={() => host.minimize()}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <line x1="2" y1="7" x2="8" y2="7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
          <button
            className="drawium-win-btn"
            aria-label={maximized ? "Restore" : "Maximize"}
            title={maximized ? "Restore" : "Maximize"}
            onClick={() => host.toggleMaximize()}
          >
            {maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <rect x="2" y="3.4" width="4.6" height="4.6" rx="0.6" stroke="currentColor" strokeWidth="1.2" />
                <path d="M3.6 3.4V2.3C3.6 2.1 3.8 2 4 2H7.7C7.9 2 8 2.1 8 2.3V6C8 6.2 7.9 6.4 7.7 6.4H6.6" stroke="currentColor" strokeWidth="1.1" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <rect x="2.2" y="2.2" width="5.6" height="5.6" rx="0.7" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            )}
          </button>
          <button
            className="drawium-win-btn close"
            aria-label="Close"
            title="Close"
            onClick={() => host.requestClose()}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M2.5 2.5L7.5 7.5M7.5 2.5L2.5 7.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      <main
        className="drawium-canvas-host"
        inert={busy || Boolean(recoveryPrompt) || Boolean(pendingAction)}
        onDropCapture={(event) => void handleDrop(event)}
      >
        {!ready ? (
          <div className="drawium-loading">Loading Drawium…</div>
        ) : (
          <Excalidraw
            key={session.id}
            excalidrawAPI={(api) => {
              if (session.id === sceneIdRef.current) {
                apiRef.current = api;
              }
            }}
            initialData={{
              elements: session.scene?.elements,
              appState: {
                ...(session.scene?.appState ?? {}),
                theme: session.scene?.appState?.theme === "light" ? "light" : "dark",
              },
              files: session.scene?.files,
              libraryItems: session.library,
              scrollToContent: Boolean(session.scene?.elements?.length),
            }}
            onChange={(elements, appState, files) => {
              if (session.id === sceneIdRef.current) {
                handleChange(elements, appState, files);
              }
            }}
            onLibraryChange={(items) => {
              if (session.id === sceneIdRef.current) {
                handleLibraryChange(items);
              }
            }}
            aiEnabled={false}
            handleKeyboardGlobally={false}
          >
            <MainMenu>
              <MainMenu.Item onSelect={() => requestAction({ kind: "new" })} shortcut="Ctrl+N">
                New drawing
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => requestAction({ kind: "open" })} shortcut="Ctrl+O">
                Open…
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => void saveDocumentFlow(false)} shortcut="Ctrl+S">
                Save
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => void saveDocumentFlow(true)} shortcut="Ctrl+Shift+S">
                Save As…
              </MainMenu.Item>
              {recent.length > 0 && (
                <>
                  <MainMenu.Separator />
                  <MainMenu.Group title="Recent drawings">
                    {recent.slice(0, 6).map((filePath) => (
                      <MainMenu.Item
                        key={filePath}
                        onSelect={() => requestAction({ kind: "open-recent", path: filePath })}
                      >
                        {baseName(filePath)}
                      </MainMenu.Item>
                    ))}
                  </MainMenu.Group>
                </>
              )}
              <MainMenu.Separator />
              <MainMenu.DefaultItems.Export />
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ToggleTheme />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
              <MainMenu.Separator />
              <MainMenu.Item onSelect={() => requestAction({ kind: "quit" })}>
                Quit
              </MainMenu.Item>
            </MainMenu>
          </Excalidraw>
        )}
      </main>

      {recoveryPrompt && (
        <div className="drawium-banner">
          <span>
            Unsaved drawing recovered
            {recoveryPrompt.sourcePath ? ` (${baseName(recoveryPrompt.sourcePath)})` : ""}.
          </span>
          <button className="primary" disabled={busy} onClick={restoreRecovered}>
            Restore
          </button>
          <button disabled={busy} onClick={() => void discardRecovered()}>Discard</button>
        </div>
      )}

      {pendingAction && (
        <div className="drawium-banner">
          <span>This drawing has unsaved changes.</span>
          <button onClick={() => setPendingAction(null)}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              const action = pendingAction;
              setPendingAction(null);
              void runAction(action);
            }}
          >
            Discard changes
          </button>
        </div>
      )}

      {toast && <div className="drawium-toast">{toast}</div>}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root element");
}
createRoot(rootEl).render(<App />);
