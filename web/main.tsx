import {
  Excalidraw,
  MainMenu,
  getSceneVersion,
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
import { createRoot } from "react-dom/client";

type PendingAction =
  | { kind: "new" }
  | { kind: "open" }
  | { kind: "open-recent"; path: string }
  | { kind: "quit" };

const host = window.drawiumHost;

function baseName(filePath: string | null): string {
  if (!filePath) {
    return "Untitled.excalidraw";
  }
  const idx = filePath.lastIndexOf("/");
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function parseSceneJson(raw: string) {
  const parsed = JSON.parse(raw);
  return restore(
    {
      elements: parsed.elements ?? [],
      appState: parsed.appState ?? {},
      files: parsed.files ?? {},
    },
    null,
    null,
  );
}

function App() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const titleNameRef = useRef<HTMLSpanElement | null>(null);
  const dirtyDotRef = useRef<HTMLSpanElement | null>(null);

  // Hot mutable refs — NEVER call React setState inside onChange!
  const elementsRef = useRef<readonly OrderedExcalidrawElement[]>([]);
  const appStateRef = useRef<AppState | null>(null);
  const filesRef = useRef<BinaryFiles>({});
  const currentPathRef = useRef<string | null>(null);
  const currentHashRef = useRef<string | null>(null);
  const savedVersionRef = useRef<number>(0);
  const latestVersionRef = useRef<number>(0);
  const recoveryVersionRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(false);
  const pointerDownRef = useRef<boolean>(false);
  const themeRef = useRef<"light" | "dark">("dark");
  const recoveryTimerRef = useRef<number | null>(null);
  const idleHandleRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const busyRef = useRef<boolean>(false);
  const libraryTimerRef = useRef<number | null>(null);
  const pendingLibraryRef = useRef<LibraryItems | null>(null);

  const [ready, setReady] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [recoveryPrompt, setRecoveryPrompt] = useState<DrawiumRecovery | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [initialScene, setInitialScene] = useState<ReturnType<typeof restore> | null>(null);
  const [initialLibrary, setInitialLibrary] = useState<LibraryItems | undefined>(undefined);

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
    if (dirtyDotRef.current) {
      dirtyDotRef.current.classList.toggle("visible", dirtyRef.current);
    }
  }, []);

  const syncTheme = useCallback((theme: "light" | "dark") => {
    if (themeRef.current === theme) {
      return;
    }
    themeRef.current = theme;
    document.documentElement.setAttribute("data-shell-theme", theme);
    if (rootRef.current) {
      rootRef.current.setAttribute("data-shell-theme", theme);
    }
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

  const cancelRecoveryTimer = useCallback(() => {
    if (recoveryTimerRef.current !== null) {
      window.clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
    if (idleHandleRef.current !== null && "cancelIdleCallback" in window) {
      window.cancelIdleCallback(idleHandleRef.current);
      idleHandleRef.current = null;
    }
  }, []);

  const flushRecoveryNow = useCallback(async () => {
    if (pointerDownRef.current || !dirtyRef.current) {
      return;
    }
    const version = latestVersionRef.current;
    if (version === recoveryVersionRef.current) {
      return;
    }
    const appState = appStateRef.current;
    if (!appState) {
      return;
    }
    const content = serializeAsJSON(
      elementsRef.current,
      appState,
      filesRef.current,
      "local",
    );
    recoveryVersionRef.current = version;
    await host
      .saveRecovery({
        content,
        sourcePath: currentPathRef.current,
      })
      .catch(() => {});
  }, []);

  const scheduleRecovery = useCallback(() => {
    cancelRecoveryTimer();
    recoveryTimerRef.current = window.setTimeout(() => {
      recoveryTimerRef.current = null;
      if (pointerDownRef.current) {
        scheduleRecovery();
        return;
      }
      if ("requestIdleCallback" in window) {
        // Wait for genuine idle time so large image-heavy boards never stutter mid-interaction.
        idleHandleRef.current = window.requestIdleCallback(() => {
          idleHandleRef.current = null;
          void flushRecoveryNow();
        });
      } else {
        void flushRecoveryNow();
      }
    }, 2000);
  }, [cancelRecoveryTimer, flushRecoveryNow]);

  const applyLoadedDoc = useCallback(
    (doc: DrawiumDoc) => {
      const restored = parseSceneJson(doc.content);
      currentPathRef.current = doc.path;
      currentHashRef.current = doc.hash;
      const version = getSceneVersion(restored.elements);
      savedVersionRef.current = version;
      latestVersionRef.current = version;
      recoveryVersionRef.current = version;
      dirtyRef.current = false;
      elementsRef.current = restored.elements as readonly OrderedExcalidrawElement[];
      filesRef.current = restored.files;
      syncTheme(restored.appState.theme === "dark" ? "dark" : "light");
      syncTitle();

      const api = apiRef.current;
      if (api) {
        api.resetScene();
        if (restored.files && Object.keys(restored.files).length > 0) {
          api.addFiles(Object.values(restored.files));
        }
        api.updateScene({
          elements: restored.elements,
          appState: restored.appState,
        });
        api.scrollToContent(restored.elements, { fitToViewport: true });
      } else {
        setInitialScene(restored);
      }
    },
    [syncTheme, syncTitle],
  );

  const resetToNew = useCallback(() => {
    cancelRecoveryTimer();
    currentPathRef.current = null;
    currentHashRef.current = null;
    savedVersionRef.current = 0;
    latestVersionRef.current = 0;
    recoveryVersionRef.current = 0;
    dirtyRef.current = false;
    elementsRef.current = [];
    filesRef.current = {};
    syncTitle();
    apiRef.current?.resetScene();
    apiRef.current?.updateScene({ appState: { theme: "dark" } });
    syncTheme("dark");
    void host.clearRecovery().catch(() => {});
  }, [cancelRecoveryTimer, syncTheme, syncTitle]);

  const saveDocumentFlow = useCallback(
    async (saveAs: boolean) => {
      if (busyRef.current) {
        return;
      }
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();
      const files = api.getFiles();
      const content = serializeAsJSON(elements, appState, files, "local");
      const targetVersion = getSceneVersion(elements);

      busyRef.current = true;
      try {
        if (!saveAs && currentPathRef.current) {
          const res = await host.save({
            path: currentPathRef.current,
            content,
            expectedHash: currentHashRef.current,
          });
          if (!res.ok || !res.meta) {
            showToast(res.error ?? "Save failed", 4000);
            return;
          }
          currentPathRef.current = res.meta.path;
          currentHashRef.current = res.meta.hash;
          savedVersionRef.current = targetVersion;
          recoveryVersionRef.current = targetVersion;
          dirtyRef.current = latestVersionRef.current !== targetVersion;
          if (res.recent) {
            setRecent(res.recent);
          }
          cancelRecoveryTimer();
          syncTitle();
          showToast("Drawing saved");
          return;
        }

        const res = await host.saveDialog({
          suggestedPath: currentPathRef.current,
          content,
        });
        if (res.cancelled) {
          return;
        }
        if (!res.ok || !res.meta) {
          showToast(res.error ?? "Save failed", 4000);
          return;
        }
        currentPathRef.current = res.meta.path;
        currentHashRef.current = res.meta.hash;
        savedVersionRef.current = targetVersion;
        recoveryVersionRef.current = targetVersion;
        dirtyRef.current = latestVersionRef.current !== targetVersion;
        if (res.recent) {
          setRecent(res.recent);
        }
        cancelRecoveryTimer();
        syncTitle();
        showToast("Drawing saved");
      } catch (err) {
        showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
      } finally {
        busyRef.current = false;
      }
    },
    [cancelRecoveryTimer, showToast, syncTitle],
  );

  const openDialogFlow = useCallback(async () => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    try {
      const res = await host.openDialog(currentPathRef.current);
      if (res.cancelled) {
        return;
      }
      if (!res.ok || !res.doc) {
        showToast(res.error ?? "Open failed", 4000);
        return;
      }
      applyLoadedDoc(res.doc);
      if (res.recent) {
        setRecent(res.recent);
      }
      setRecoveryPrompt(null);
      void host.clearRecovery().catch(() => {});
    } catch (err) {
      showToast(`Open failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
    } finally {
      busyRef.current = false;
    }
  }, [applyLoadedDoc, showToast]);

  const openRecentFlow = useCallback(
    async (filePath: string) => {
      if (busyRef.current) {
        return;
      }
      busyRef.current = true;
      try {
        const res = await host.openPath(filePath);
        if (!res.ok || !res.doc) {
          showToast(res.error ?? "Open failed", 4000);
          return;
        }
        applyLoadedDoc(res.doc);
        if (res.recent) {
          setRecent(res.recent);
        }
        setRecoveryPrompt(null);
        void host.clearRecovery().catch(() => {});
      } catch (err) {
        showToast(`Open failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
      } finally {
        busyRef.current = false;
      }
    },
    [applyLoadedDoc, showToast],
  );

  const runAction = useCallback(
    (action: PendingAction) => {
      switch (action.kind) {
        case "new":
          resetToNew();
          break;
        case "open":
          void openDialogFlow();
          break;
        case "open-recent":
          void openRecentFlow(action.path);
          break;
        case "quit":
          host.forceQuit();
          break;
      }
    },
    [openDialogFlow, openRecentFlow, resetToNew],
  );

  const requestAction = useCallback(
    (action: PendingAction) => {
      if (dirtyRef.current) {
        setPendingAction(action);
      } else {
        runAction(action);
      }
    },
    [runAction],
  );

  // Sync maximize state and OS close requests (Alt+F4, GNOME Overview, titlebar X).
  useEffect(() => {
    void host.isMaximized().then(setMaximized);
    const unsubMax = host.onMaximizedChanged(setMaximized);
    const unsubClose = host.onCloseRequested(() => {
      if (dirtyRef.current) {
        setPendingAction({ kind: "quit" });
      } else {
        host.forceQuit();
      }
    });
    return () => {
      unsubMax();
      unsubClose();
    };
  }, []);

  // Boot from Electron main process once.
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
            const parsedLib = JSON.parse(data.library);
            const items = restoreLibraryItems(parsedLib.libraryItems ?? parsedLib, "published");
            setInitialLibrary(items);
          } catch {
            // ignore corrupted local library cache
          }
        }
        if (data.doc) {
          const restored = parseSceneJson(data.doc.content);
          currentPathRef.current = data.doc.path;
          currentHashRef.current = data.doc.hash;
          const version = getSceneVersion(restored.elements);
          savedVersionRef.current = version;
          recoveryVersionRef.current = version;
          dirtyRef.current = false;
          elementsRef.current = restored.elements as readonly OrderedExcalidrawElement[];
          filesRef.current = restored.files;
          syncTheme(restored.appState.theme === "light" ? "light" : "dark");
          setInitialScene(restored);
        } else {
          if (data.openError) {
            showToast(data.openError, 4500);
          }
          if (data.recovery) {
            setRecoveryPrompt(data.recovery);
          }
        }
      } catch (err) {
        showToast(`Startup failed: ${String(err)}`, 5000);
      } finally {
        if (!cancelled) {
          setReady(true);
          window.requestAnimationFrame(syncTitle);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast, syncTheme, syncTitle]);

  // Global keyboard shortcuts (capture phase so Excalidraw doesn't swallow Ctrl+S/O/N).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        event.stopPropagation();
        void saveDocumentFlow(event.shiftKey);
      } else if (key === "o") {
        event.preventDefault();
        event.stopPropagation();
        requestAction({ kind: "open" });
      } else if (key === "n") {
        event.preventDefault();
        event.stopPropagation();
        requestAction({ kind: "new" });
      }
    };
    const onPointerDown = () => {
      pointerDownRef.current = true;
    };
    const onPointerUp = () => {
      pointerDownRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
    };
  }, [requestAction, saveDocumentFlow]);

  // Hot-path change callback: zero React setState, O(1) skip on pure pan/zoom/selection.
  const handleChange = useCallback(
    (
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      appStateRef.current = appState;
      filesRef.current = files;

      const theme = appState.theme === "dark" ? "dark" : "light";
      if (theme !== themeRef.current) {
        syncTheme(theme);
      }

      if (elements === elementsRef.current) {
        return;
      }
      elementsRef.current = elements;

      const version = getSceneVersion(elements);
      latestVersionRef.current = version;
      const isDirty = version !== savedVersionRef.current;
      if (isDirty !== dirtyRef.current) {
        dirtyRef.current = isDirty;
        syncTitle();
      }
      if (isDirty && version !== recoveryVersionRef.current) {
        scheduleRecovery();
      }
    },
    [scheduleRecovery, syncTheme, syncTitle],
  );

  const handleLibraryChange = useCallback((items: LibraryItems) => {
    pendingLibraryRef.current = items;
    if (libraryTimerRef.current !== null) {
      window.clearTimeout(libraryTimerRef.current);
    }
    libraryTimerRef.current = window.setTimeout(() => {
      libraryTimerRef.current = null;
      const latest = pendingLibraryRef.current;
      if (!latest) {
        return;
      }
      void host
        .saveLibrary(
          JSON.stringify({
            type: "excalidrawlib",
            version: 2,
            libraryItems: latest,
          }),
        )
        .catch(() => {});
    }, 500);
  }, []);

  const restoreRecovered = useCallback(() => {
    if (!recoveryPrompt) {
      return;
    }
    try {
      const restored = parseSceneJson(recoveryPrompt.content);
      currentPathRef.current = recoveryPrompt.sourcePath;
      currentHashRef.current = null;
      savedVersionRef.current = -1;
      dirtyRef.current = true;
      elementsRef.current = restored.elements as readonly OrderedExcalidrawElement[];
      filesRef.current = restored.files;
      syncTheme(restored.appState.theme === "dark" ? "dark" : "light");
      syncTitle();

      const api = apiRef.current;
      if (api) {
        api.resetScene();
        if (restored.files && Object.keys(restored.files).length > 0) {
          api.addFiles(Object.values(restored.files));
        }
        api.updateScene({
          elements: restored.elements,
          appState: restored.appState,
        });
        api.scrollToContent(restored.elements, { fitToViewport: true });
      }
      showToast("Recovered unsaved drawing");
    } catch {
      showToast("Failed to restore recovery snapshot", 4000);
    } finally {
      setRecoveryPrompt(null);
    }
  }, [recoveryPrompt, showToast, syncTheme, syncTitle]);

  const discardRecovered = useCallback(() => {
    setRecoveryPrompt(null);
    void host.clearRecovery().catch(() => {});
  }, []);

  return (
    <div ref={rootRef} className="drawium-root" data-shell-theme="dark">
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
            className="drawium-dirty-dot"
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

      <main className="drawium-canvas-host">
        {!ready ? (
          <div className="drawium-loading">Loading Drawium…</div>
        ) : (
          <Excalidraw
            excalidrawAPI={(api) => {
              apiRef.current = api;
            }}
            initialData={{
              elements: initialScene?.elements,
              appState: {
                ...(initialScene?.appState ?? {}),
                theme: initialScene?.appState?.theme === "light" ? "light" : "dark",
              },
              files: initialScene?.files,
              libraryItems: initialLibrary,
              scrollToContent: Boolean(initialScene?.elements?.length),
            }}
            onChange={handleChange}
            onLibraryChange={handleLibraryChange}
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
          <button className="primary" onClick={restoreRecovered}>
            Restore
          </button>
          <button onClick={discardRecovered}>Discard</button>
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
              runAction(action);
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
