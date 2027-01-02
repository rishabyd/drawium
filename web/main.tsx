import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { Workspace } from "./workspace";
import type { TabView } from "./workspace";
import { shortcutAction } from "./editor-bridge";
import { appScaleOptions } from "../settings";
import type { DrawiumSettings } from "../settings";

const host = window.drawiumHost;
const workspace = new Workspace(host);
window.drawiumWorkspace = workspace.bridge;

function SettingsDialog({ settings, appVersion, temporaryMcp }: {
  settings: DrawiumSettings;
  appVersion: string;
  temporaryMcp: boolean;
}) {
  const [disableTemporary, setDisableTemporary] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [update, setUpdate] = useState<DrawiumUpdateResult | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await workspace.saveSettings(draft, disableTemporary);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }

  async function checkForUpdates() {
    setCheckingUpdates(true);
    setUpdate(null);
    try {
      const result = await host.checkForUpdates();
      if (!dialog.current?.isConnected) return;
      if (result.ok && result.updateAvailable) {
        workspace.requestUpdate();
      } else {
        setUpdate(result);
      }
    } catch (error) {
      setUpdate({ ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setCheckingUpdates(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="drawium-dialog drawium-settings"
      aria-labelledby="drawium-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) workspace.closeSettings();
      }}
    >
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!saving && !checkingUpdates) void save();
      }}>
        <h2 id="drawium-settings-title">Settings</h2>
        <fieldset disabled={saving}>
          <label>
            Appearance
            <select
              value={draft.appearance}
              onChange={(event) => setDraft({
                ...draft, appearance: event.currentTarget.value as DrawiumSettings["appearance"],
              })}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label>
            App scaling
            <select
              value={draft.appScale}
              onChange={(event) => setDraft({ ...draft, appScale: Number(event.currentTarget.value) })}
            >
              {appScaleOptions.map((scale) => <option key={scale} value={scale}>{scale}%</option>)}
            </select>
          </label>
          <label>
            On startup
            <select
              value={draft.restoreTabs ? "restore" : "blank"}
              onChange={(event) => setDraft({ ...draft, restoreTabs: event.currentTarget.value === "restore" })}
            >
              <option value="restore">Restore open tabs</option>
              <option value="blank">Start with a blank drawing</option>
            </select>
          </label>
          <label>
            MCP access
            <select
              value={draft.mcpEnabled ? "enabled" : temporaryMcp && !disableTemporary ? "temporary" : "disabled"}
              onChange={(event) => {
                const mode = event.currentTarget.value;
                setDisableTemporary(mode === "disabled");
                setDraft({ ...draft, mcpEnabled: mode === "enabled" });
              }}
            >
              {temporaryMcp && <option value="temporary">This session only</option>}
              <option value="disabled">Disabled</option>
              <option value="enabled">Enabled on startup</option>
            </select>
          </label>
        </fieldset>
        <section className="drawium-settings-updates" aria-label="Updates">
          <div className="drawium-update-controls">
            <span>Installed version {appVersion}</span>
            <button type="button" disabled={saving || checkingUpdates} onClick={() => void checkForUpdates()}>
              {checkingUpdates ? "Checking…" : "Check for Updates"}
            </button>
          </div>
          {update && <p role="status">{update.ok
            ? `Latest version ${update.latestVersion}. No update available.`
            : `Could not check for updates. ${update.error}`}</p>}
        </section>
        {error && <p role="alert">{error}</p>}
        <div className="drawium-dialog-actions">
          <button type="button" disabled={saving} onClick={() => workspace.closeSettings()}>Cancel</button>
          <button type="submit" className="primary" disabled={saving || checkingUpdates}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </dialog>
  );
}

function App() {
  const view = useSyncExternalStore(workspace.subscribe, workspace.getView);
  const [temporaryMcp, setTemporaryMcp] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const draggedTab = useRef<string | null>(null);
  const tabStrip = useRef<HTMLDivElement | null>(null);
  const active = view.tabs.find((tab) => tab.id === view.activeId);
  const blocked = view.modal || Boolean(view.confirmation);
  const hasTabs = view.tabs.length >= 2;

  useEffect(() => {
    const systemAppearance = window.matchMedia("(prefers-color-scheme: dark)");
    const syncSystemTheme = () => workspace.setSystemTheme(systemAppearance.matches ? "dark" : "light");
    syncSystemTheme();
    systemAppearance.addEventListener("change", syncSystemTheme);
    void host.isMaximized().then(setMaximized);
    const unsubMax = host.onMaximizedChanged(setMaximized);
    const unsubPresentation = host.onPresentationChanged((enabled) => workspace.setPresentation(enabled));
    const unsubCloseOtherTabs = host.onCloseOtherTabs((tabId) => workspace.requestCloseOthers(tabId));
    const unsubMcpStatus = host.onMcpStatus((temporary, error) => {
      setTemporaryMcp(temporary);
      if (error) workspace.notify(error, 8000);
    });
    const unsubMcp = host.onMcpRequest((request) => workspace.handleMcp(request));
    const unsubOpen = host.onOpenRequested((path) => workspace.queueOpenPath(path));
    const unsubClose = host.onCloseRequested(() => workspace.requestQuit());
    const onKeyDown = (event: KeyboardEvent) => {
      const current = workspace.getView();
      const action = shortcutAction(event, current.presentation && !current.modal && !current.confirmation);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          workspace.action(action);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    void workspace.init();
    return () => {
      unsubMax();
      unsubPresentation();
      unsubCloseOtherTabs();
      unsubMcp();
      unsubMcpStatus();
      unsubOpen();
      unsubClose();
      systemAppearance.removeEventListener("change", syncSystemTheme);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-shell-theme", view.theme);
    document.title = `${active?.title ?? "Drawium"}${active?.dirty ? " •" : ""} — Drawium`;
  }, [active?.title, active?.dirty, view.theme]);

  useEffect(() => {
    tabStrip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [view.activeId]);

  function showTabMenu(event: ReactMouseEvent<HTMLElement>, tab: TabView) {
    event.preventDefault();
    if (blocked) return;
    const anchor = event.currentTarget.getBoundingClientRect();
    const usePointer = event.clientX !== 0 || event.clientY !== 0;
    const x = usePointer ? event.clientX : anchor.left;
    const y = usePointer ? event.clientY : anchor.bottom;
    host.showTabMenu(tab.id, tab.path, hasTabs, x, y);
  }

  return (
    <div className="drawium-root" data-shell-theme={view.theme}>
      <header
        className="drawium-titlebar"
        hidden={view.presentation}
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest(".drawium-tb-controls")) {
            host.toggleMaximize();
          }
        }}
      >
        <div className="drawium-tb-left">
          <img className="drawium-brand-badge" src="/drawium.svg" alt="" width="18" height="18" />
          <span className="drawium-brand-name">Drawium</span>
        </div>

        <div className="drawium-tb-center">
          {!hasTabs && active?.path ? (
            <button className="drawium-doc-name drawium-doc-menu" type="button" aria-haspopup="menu"
              title={`File actions for ${active.title}`} disabled={blocked}
              onClick={(event) => showTabMenu(event, active)} onContextMenu={(event) => showTabMenu(event, active)}>
              {active.title}
            </button>
          ) : <span className="drawium-doc-name">{active?.title ?? "Drawium"}</span>}
          <span
            className={`drawium-dirty-dot${active?.dirty ? " visible" : ""}`}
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
              <path d="M1 5H9" stroke="currentColor" />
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
                <rect x="1.5" y="3.5" width="5" height="5" stroke="currentColor" />
                <path d="M3.5 3.5V1.5H8.5V6.5H6.5" stroke="currentColor" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" />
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
              <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" />
            </svg>
          </button>
        </div>
      </header>

      <div className="drawium-tabs-bar" hidden={view.presentation || !hasTabs}>
        <div className="drawium-tabs" role="tablist" aria-label="Open drawings" ref={tabStrip}>
          {view.tabs.map((tab) => (
            <div key={tab.id}
              className={`drawium-tab${tab.id === view.activeId ? " active" : ""}`}
              onContextMenu={(event) => showTabMenu(event, tab)}
              onDragOver={(event) => {
                if (draggedTab.current) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }
              }}
              onDrop={(event) => {
                if (draggedTab.current) {
                  event.preventDefault();
                  workspace.reorder(draggedTab.current, tab.id);
                  draggedTab.current = null;
                }
              }}
            >
              <button
                className="drawium-tab-label"
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={tab.id === view.activeId}
                aria-haspopup="menu"
                aria-controls={`panel-${tab.id}`}
                tabIndex={tab.id === view.activeId ? 0 : -1}
                title={`${tab.path ?? tab.title}${tab.dirty ? " (unsaved changes)" : ""}`}
                disabled={blocked}
                draggable={!blocked}
                onDragStart={(event) => {
                  draggedTab.current = tab.id;
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("application/x-drawium-tab", tab.id);
                }}
                onDragEnd={() => { draggedTab.current = null; }}
                onClick={() => workspace.select(tab.id)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    workspace.action(event.key === "ArrowLeft" ? "previous-tab" : "next-tab");
                  }
                }}
              >
                <span className="drawium-tab-name">{tab.title}</span>
                {tab.dirty && <span className="drawium-tab-dirty" aria-label="Unsaved changes" />}
                {tab.busy && <span className="drawium-tab-saving" aria-label="Saving" />}
              </button>
              <button
                className="drawium-tab-close"
                type="button"
                aria-label={`Close ${tab.title}`}
                title="Close tab"
                disabled={blocked || tab.busy}
                onClick={() => workspace.requestClose(tab.id)}
              >×</button>
            </div>
          ))}
        </div>
        <button className="drawium-tab-add" type="button" title="New tab (Ctrl+T)" aria-label="New tab"
          disabled={!view.ready || blocked} onClick={() => workspace.newTab()}>+</button>
      </div>

      <main className="drawium-canvas-host" inert={blocked}>
        {/* Moving an iframe in the DOM reloads its document. Keep the editor
            frames in a stable order independently of the draggable tab strip. */}
        {view.tabs.filter((tab) => tab.mounted).sort((a, b) => a.id.localeCompare(b.id)).map((tab) => (
          <iframe
            key={tab.id}
            id={`panel-${tab.id}`}
            className={`drawium-editor-frame${tab.id === view.activeId && !tab.error ? " active" : ""}`}
            data-tab-id={tab.id}
            role="tabpanel"
            aria-labelledby={`tab-${tab.id}`}
            aria-hidden={tab.id !== view.activeId || Boolean(tab.error)}
            title={tab.title}
            tabIndex={tab.id === view.activeId ? 0 : -1}
            inert={tab.id !== view.activeId || blocked || tab.busy}
            src={`/editor.html?tab=${encodeURIComponent(tab.id)}`}
            ref={(frame) => workspace.attachFrame(tab.id, frame)}
          />
        ))}
        {(!view.ready || (active && !active.initialized && !active.error)) && (
          <div className="drawium-loading">{view.ready ? `Opening ${active?.title ?? "drawing"}…` : "Loading Drawium…"}</div>
        )}
        {active?.error && (
          <div className="drawium-tab-error">
            <strong>Could not open {active.title}</strong>
            <span>{active.error}</span>
            <div>
              {!active.mounted && <button onClick={() => workspace.retry(active.id)}>Retry</button>}
              <button onClick={() => workspace.requestClose(active.id)}>Close tab</button>
            </div>
          </div>
        )}
      </main>

      {view.confirmation && (
        <div className="drawium-modal-backdrop">
          <section className="drawium-dialog drawium-close-dialog" role="alertdialog" aria-modal="true" aria-labelledby="drawium-close-title">
            <h2 id="drawium-close-title">{view.confirmation.update
              ? "Save changes before updating?"
              : view.confirmation.quit ? "Save changes before quitting?" : "Save changes before closing?"}</h2>
            {view.confirmation.names.length > 0 && <ul>{view.confirmation.names.map((name, index) => <li key={`${index}-${name}`}>{name}</li>)}</ul>}
            <div className="drawium-dialog-actions">
              <button disabled={view.confirming} onClick={() => workspace.cancelClose()}>Cancel</button>
              <button className="destructive" disabled={view.confirming} onClick={() => void workspace.confirmClose("discard")}>Discard changes</button>
              <button className="primary" disabled={view.confirming} onClick={() => void workspace.confirmClose("save")}>
                {view.confirmation.names.length > 1 ? "Save all" : "Save"}
              </button>
            </div>
          </section>
        </div>
      )}
      {view.installingUpdate && (
        <div className="drawium-modal-backdrop">
          <section className="drawium-dialog" role="status">
            <h2>Updating Drawium…</h2>
            <p>Drawium will restart after the update is installed.</p>
          </section>
        </div>
      )}
      {view.settingsOpen && <SettingsDialog temporaryMcp={temporaryMcp} settings={view.settings} appVersion={view.appVersion} />}
      {view.toast && <div className="drawium-toast" role="status">{view.toast}</div>}
    </div>
  );
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing #root element");
}
createRoot(root).render(<App />);
