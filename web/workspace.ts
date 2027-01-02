import type { McpReply, McpRequest } from "../electron/mcp-schema";
import { sameDocument } from "./document-state";
import type { DocumentSnapshot } from "./document-state";
import type { EditorHandle, Theme, WorkspaceAction, WorkspaceBridge } from "./editor-bridge";
import { defaultSettings } from "../settings";
import type { DrawiumSettings } from "../settings";

type SceneMode = "clean" | "recovered" | "imported";

interface Tab {
  id: string;
  title: string;
  path: string | null;
  canonicalPath: string | null;
  hash: string | null;
  content: string | null;
  mode: SceneMode;
  loaded: boolean;
  mounted: boolean;
  initialized: boolean;
  loading: boolean;
  error: string | null;
  busy: boolean;
  dirty: boolean;
  saved: DocumentSnapshot | null;
  latest: DocumentSnapshot | null;
  recovered: DocumentSnapshot | null;
  generation: number;
  recoveryTimer: number | null;
  idleHandle: number | null;
  writingRecovery: boolean;
  recoveryFailed: boolean;
  frame: HTMLIFrameElement | null;
  editor: EditorHandle | null;
}

export interface TabView {
  id: string;
  title: string;
  path: string | null;
  dirty: boolean;
  busy: boolean;
  mounted: boolean;
  initialized: boolean;
  loading: boolean;
  error: string | null;
}

interface CloseRequest {
  ids: string[];
  quit: boolean;
  update?: boolean;
}

export interface WorkspaceView {
  tabs: TabView[];
  activeId: string | null;
  theme: Theme;
  ready: boolean;
  modal: boolean;
  settingsOpen: boolean;
  settings: DrawiumSettings;
  appVersion: string;
  presentation: boolean;
  installingUpdate: boolean;
  confirming: boolean;
  confirmation: { quit: boolean; update?: boolean; names: string[] } | null;
  toast: string | null;
}

function filename(path: string): string {
  return path.split("/").pop() || "Untitled.excalidraw";
}

export class Workspace {
  private tabs: Tab[] = [];
  private activeId: string | null = null;
  private ready = false;
  private sessionLoaded = false;
  private modal = false;
  private settingsOpen = false;
  private settings = defaultSettings;
  private appVersion = "";
  private presentation = false;
  private systemTheme: Theme = "dark";
  private openingPaths = false;
  private incomingPaths: string[] = [];
  private pendingClose: CloseRequest | null = null;
  private confirming = false;
  private quitAfterBusy: "quit" | "update" | null = null;
  private quitting = false;
  private installingUpdate = false;
  private recent: string[] = [];
  private toast: string | null = null;
  private toastTimer: number | null = null;
  private sessionWrites: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private view: WorkspaceView = {
    tabs: [], activeId: null, theme: "dark", ready: false, modal: false,
    settingsOpen: false, settings: defaultSettings, appVersion: "", presentation: false, installingUpdate: false,
    confirming: false, confirmation: null, toast: null,
  };

  constructor(private readonly host: DrawiumHost) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getView = () => this.view;

  private get active(): Tab | undefined {
    return this.find(this.activeId);
  }

  private find(id: string | null): Tab | undefined {
    return this.tabs.find((tab) => tab.id === id);
  }

  private get blocked(): boolean {
    return this.modal || Boolean(this.pendingClose) || this.confirming || this.quitting;
  }

  private get theme(): Theme {
    return this.settings.appearance === "system" ? this.systemTheme : this.settings.appearance;
  }

  setSystemTheme(theme: Theme): void {
    this.systemTheme = theme;
    if (this.ready && this.settings.appearance === "system") {
      this.publish();
    }
  }

  setPresentation(enabled: boolean): void {
    if (this.presentation === enabled) return;
    this.presentation = enabled;
    this.publish();
    this.focusActive();
  }

  private openSettings(): void {
    if (!this.ready || this.blocked) {
      return;
    }
    this.settingsOpen = true;
    this.modal = true;
    this.publish();
  }

  closeSettings(): void {
    if (!this.settingsOpen) {
      return;
    }
    this.settingsOpen = false;
    this.modal = false;
    this.publish();
    this.focusActive();
    this.afterOperation();
  }

  async saveSettings(settings: DrawiumSettings, disableTemporary = false): Promise<void> {
    const result = await this.host.saveSettings(settings, disableTemporary);
    if (!result.ok) {
      throw new Error(result.error ?? "Could not save settings");
    }
    this.settings = settings;
    this.closeSettings();
  }

  private publish(): void {
    const active = this.active;
    const previous = this.view;
    const theme = this.theme;
    const closeNames = this.pendingClose?.ids.flatMap((id) => {
      const tab = this.find(id);
      return tab?.dirty ? [tab.title] : [];
    }) ?? [];
    this.view = {
      tabs: this.tabs.map(({ id, title, path, dirty, busy, mounted, initialized, loading, error }) =>
        ({ id, title, path, dirty, busy, mounted, initialized, loading, error })),
      activeId: this.activeId,
      theme,
      ready: this.ready,
      settingsOpen: this.settingsOpen,
      settings: this.settings,
      appVersion: this.appVersion,
      presentation: this.presentation,
      installingUpdate: this.installingUpdate,
      modal: this.modal || this.confirming || this.quitting || (Boolean(this.pendingClose) && closeNames.length === 0),
      confirming: this.confirming,
      confirmation: this.pendingClose && closeNames.length ? {
        quit: this.pendingClose.quit,
        update: this.pendingClose.update,
        names: closeNames,
      } : null,
      toast: this.toast,
    };
    const oldActive = previous.tabs.find((tab) => tab.id === previous.activeId);
    if (active?.title !== oldActive?.title || active?.dirty !== oldActive?.dirty) {
      this.host.setTitle(`${active?.title ?? "Drawium"}${active?.dirty ? " •" : ""} — Drawium`);
    }
    if (theme !== previous.theme) {
      this.host.setThemeBg(theme);
      for (const tab of this.tabs) {
        tab.editor?.setTheme(theme);
      }
    }
    for (const tab of this.tabs) {
      if (previous.presentation !== this.presentation) tab.editor?.setPresentation(this.presentation);
      tab.editor?.setInteractive(tab.id === this.activeId && !this.blocked && !tab.busy && !tab.loading, tab.id === this.activeId);
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  notify(message: string, duration = 3000): void {
    this.toast = message;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toast = null;
      this.toastTimer = null;
      this.publish();
    }, duration);
    this.publish();
  }

  private untitledName(): string {
    let index = 1;
    while (this.tabs.some((tab) => tab.title === `Untitled ${index}.excalidraw`)) {
      index++;
    }
    return `Untitled ${index}.excalidraw`;
  }

  private makeTab(options: Partial<Tab> = {}): Tab {
    return {
      id: crypto.randomUUID(), title: this.untitledName(), path: null, canonicalPath: null, hash: null,
      content: null, mode: "clean", loaded: true,
      mounted: false, initialized: false, loading: false, error: null, busy: false, dirty: false,
      saved: null, latest: null, recovered: null, generation: 0, recoveryTimer: null, idleHandle: null,
      writingRecovery: false, recoveryFailed: false, frame: null, editor: null,
      ...options,
    };
  }

  private session(): DrawiumSession {
    return { tabs: this.tabs.map(({ id, path, title }) => ({ id, path, title })), activeTabId: this.activeId };
  }

  private persistSession(session = this.session()): Promise<void> {
    if (!this.sessionLoaded) {
      return Promise.resolve();
    }
    const pending = this.sessionWrites.catch(() => {}).then(async () => {
      const result = await this.host.saveSession(session);
      if (!result.ok) {
        throw new Error(result.error ?? "Could not save the tab session");
      }
    });
    this.sessionWrites = pending;
    return pending;
  }

  private queueSession(): void {
    void this.persistSession().catch((error) => this.notify(String(error), 4000));
  }

  async init(): Promise<void> {
    let errors: string[] = [];
    let recoveredCount = 0;
    try {
      const data = await this.host.init();
      this.sessionLoaded = true;
      this.recent = data.recent;
      this.settings = data.settings;
      this.appVersion = data.appVersion;
      this.presentation = data.presentation;
      errors = data.openErrors;
      // Restore tab identities before loading any editors. Clean background
      // files are read only when selected, and recovered snapshots stay intact.
      const recoveries = new Map(data.recoveries.map((item) => [item.tabId, item]));
      for (const entry of data.session.tabs) {
        const recovery = recoveries.get(entry.id);
        if (recovery) {
          this.tabs.push(this.recoveredTab(recovery, entry.title));
          recoveries.delete(entry.id);
          recoveredCount++;
        } else if (this.settings.restoreTabs) {
          this.tabs.push(this.makeTab({
            id: entry.id, title: entry.title, path: entry.path, canonicalPath: entry.canonicalPath,
            loaded: !entry.path,
          }));
        }
      }
      for (const recovery of recoveries.values()) {
        this.tabs.push(this.recoveredTab(recovery));
        recoveredCount++;
      }
      // Older session files and aliases may describe the same file twice.
      // Keep recovered work; duplicate dirty snapshots become untitled copies.
      const unique = new Map<string, Tab>();
      for (const tab of [...this.tabs]) {
        if (!tab.canonicalPath) {
          continue;
        }
        const other = unique.get(tab.canonicalPath);
        if (!other) {
          unique.set(tab.canonicalPath, tab);
        } else if (tab.dirty && other.dirty) {
          tab.path = null;
          tab.canonicalPath = null;
          tab.hash = null;
          tab.title = `Recovered ${tab.title}`;
        } else {
          const keep = tab.dirty ? tab : other;
          const discard = tab.dirty ? other : tab;
          this.tabs = this.tabs.filter((item) => item !== discard);
          unique.set(keep.canonicalPath!, keep);
        }
      }
      this.activeId = this.find(data.session.activeTabId)?.id ?? this.tabs.find((tab) => tab.dirty)?.id ?? this.tabs[0]?.id ?? null;
      for (const doc of data.docs) {
        const tab = this.addDocument(doc);
        this.activeId = tab.id;
      }
    } catch (error) {
      errors.push(`Startup failed: ${String(error)}`);
    }
    if (!this.active) {
      const tab = this.makeTab();
      this.tabs.push(tab);
      this.activeId = tab.id;
    }
    this.ready = true;
    this.publish();
    this.select(this.activeId!);
    if (recoveredCount > 0) {
      this.notify(`Recovered ${recoveredCount} unsaved drawing${recoveredCount === 1 ? "" : "s"}`, 4500);
    }
    if (errors.length) {
      this.notify(errors.join("\n"), 5000);
    }
    this.host.rendererReady();
    this.drainIncoming();
  }

  private recoveredTab(item: DrawiumRecovery, title?: string): Tab {
    return this.makeTab({
      id: item.tabId,
      title: item.sourcePath ? filename(item.sourcePath) : title ?? this.untitledName(),
      path: item.sourcePath, canonicalPath: item.canonicalPath, hash: item.sourceHash,
      content: item.content, mode: "recovered", dirty: true,
    });
  }

  private assignDocument(tab: Tab, doc: DrawiumDoc): void {
    Object.assign(tab, {
      path: doc.path, canonicalPath: doc.canonicalPath, title: doc.name, hash: doc.hash,
      content: doc.content, loaded: true, error: null,
    });
  }

  private addDocument(doc: DrawiumDoc): Tab {
    const existing = this.tabs.find((tab) => tab.canonicalPath === doc.canonicalPath);
    if (existing) {
      if (!existing.loaded && !existing.loading && !existing.dirty) {
        this.assignDocument(existing, doc);
      }
      return existing;
    }
    const tab = this.makeTab();
    this.assignDocument(tab, doc);
    this.tabs.push(tab);
    return tab;
  }

  newTab(title?: string): Tab | undefined {
    if (!this.ready || this.blocked) {
      return;
    }
    const tab = this.makeTab(title ? { title } : {});
    this.tabs.push(tab);
    this.select(tab.id);
    return tab;
  }

  select(id: string): void {
    if (this.blocked) {
      return;
    }
    const tab = this.find(id);
    if (!tab) {
      return;
    }
    const previous = this.active;
    this.activeId = id;
    if (previous && previous.id !== id) {
      previous.editor?.setInteractive(false, false);
      this.refreshSnapshot(previous);
      this.scheduleRecovery(previous);
    }
    if (!tab.loaded && !tab.loading) {
      void this.loadTab(tab);
    } else if (tab.loaded) {
      tab.mounted = true;
    }
    this.publish();
    this.queueSession();
    this.focusActive();
  }

  private async loadTab(tab: Tab): Promise<void> {
    if (!tab.path || tab.loading) {
      return;
    }
    tab.loading = true;
    tab.error = null;
    this.publish();
    try {
      const result = await this.host.openPath(tab.path);
      if (this.find(tab.id) !== tab) {
        return;
      }
      if (!result.ok || !result.doc) {
        throw new Error(result.error ?? "Could not open drawing");
      }
      this.assignDocument(tab, result.doc);
      this.updateRecent(result.recent);
      if (this.activeId === tab.id) {
        tab.mounted = true;
      }
    } catch (error) {
      tab.error = String(error);
    } finally {
      tab.loading = false;
      this.publish();
      this.afterOperation();
    }
  }

  retry(id: string): void {
    const tab = this.find(id);
    if (tab && !tab.loaded) {
      void this.loadTab(tab);
    }
  }

  attachFrame(id: string, frame: HTMLIFrameElement | null): void {
    const tab = this.find(id);
    if (tab) {
      tab.frame = frame;
    }
  }

  private fromFrame(id: string, source: Window): Tab | undefined {
    const tab = this.find(id);
    return tab?.frame?.contentWindow === source ? tab : undefined;
  }

  private focusActive(): void {
    const tab = this.active;
    if (!tab?.editor || !tab.initialized || this.blocked || tab.busy) {
      return;
    }
    window.setTimeout(() => {
      if (tab === this.active && !this.blocked && !tab.busy) {
        tab.editor?.focus();
      }
    }, 0);
  }

  private updateRecent(paths?: string[]): void {
    if (!paths) {
      return;
    }
    this.recent = paths;
    for (const tab of this.tabs) {
      tab.editor?.setRecent(paths);
    }
  }

  private receiveChange(tab: Tab, snapshot: DocumentSnapshot): void {
    if (!tab.initialized) {
      tab.initialized = true;
      tab.latest = snapshot;
      tab.saved = tab.mode === "clean" ? snapshot : null;
      tab.recovered = tab.mode === "recovered" ? snapshot : null;
      tab.content = null;
      this.publish();
      if (tab.mode === "imported") {
        this.scheduleRecovery(tab);
      }
      if (tab === this.active) {
        this.focusActive();
      }
      return;
    }
    this.trackSnapshot(tab, snapshot);
  }

  private trackSnapshot(tab: Tab, snapshot: DocumentSnapshot): void {
    const changed = !sameDocument(snapshot, tab.latest);
    tab.latest = snapshot;
    const wasDirty = tab.dirty;
    tab.dirty = !sameDocument(snapshot, tab.saved);
    if (wasDirty !== tab.dirty) {
      this.publish();
    }
    if (tab.dirty && changed) {
      this.scheduleRecovery(tab);
    } else if (wasDirty && !tab.dirty && !tab.busy) {
      void this.clearSnapshot(tab).catch((error) => this.notify(String(error), 4000));
    }
  }

  private refreshSnapshot(tab: Tab): void {
    const snapshot = tab.editor?.snapshot();
    if (snapshot && tab.initialized) {
      this.trackSnapshot(tab, snapshot);
    }
  }

  private cancelRecovery(tab: Tab): void {
    if (tab.recoveryTimer !== null) {
      window.clearTimeout(tab.recoveryTimer);
      tab.recoveryTimer = null;
    }
    if (tab.idleHandle !== null) {
      window.cancelIdleCallback(tab.idleHandle);
      tab.idleHandle = null;
    }
  }

  private scheduleRecovery(tab: Tab): void {
    this.cancelRecovery(tab);
    if (!tab.dirty || tab.busy || !tab.initialized || this.quitting || this.find(tab.id) !== tab ||
      (this.confirming && this.pendingClose?.ids.includes(tab.id))) {
      return;
    }
    tab.recoveryTimer = window.setTimeout(() => {
      tab.recoveryTimer = null;
      if ("requestIdleCallback" in window) {
        tab.idleHandle = window.requestIdleCallback(() => {
          tab.idleHandle = null;
          void this.flushRecovery(tab);
        }, { timeout: 1000 });
      } else {
        void this.flushRecovery(tab);
      }
    }, 2000);
  }

  private async flushRecovery(tab: Tab): Promise<void> {
    if (this.find(tab.id) !== tab || tab.busy || !tab.dirty || this.quitting ||
      (this.confirming && this.pendingClose?.ids.includes(tab.id))) {
      return;
    }
    if (tab.writingRecovery || tab.editor?.isInteracting()) {
      this.scheduleRecovery(tab);
      return;
    }
    const generation = tab.generation;
    tab.writingRecovery = true;
    try {
      const data = tab.editor?.read(tab.recovered);
      if (!data) {
        return;
      }
      const result = await this.host.saveRecovery({
        tabId: tab.id, content: data.content, sourcePath: tab.path, sourceHash: tab.hash,
      });
      if (generation === tab.generation && this.find(tab.id) === tab) {
        if (!result.ok) {
          throw new Error("Recovery write failed");
        }
        tab.recovered = data.snapshot;
        tab.recoveryFailed = false;
      }
    } catch {
      if (generation === tab.generation && !tab.recoveryFailed) {
        tab.recoveryFailed = true;
        this.notify(`Could not save recovery for ${tab.title}. Retrying…`, 4000);
      }
    } finally {
      tab.writingRecovery = false;
      if (tab.dirty && !sameDocument(tab.latest, tab.recovered)) {
        this.scheduleRecovery(tab);
      }
    }
  }

  private async clearSnapshot(tab: Tab): Promise<void> {
    this.cancelRecovery(tab);
    tab.generation++;
    tab.recovered = null;
    tab.recoveryFailed = false;
    const result = await this.host.clearRecovery(tab.id);
    if (!result.ok) {
      throw new Error(`Could not clear recovery for ${tab.title}`);
    }
  }

  private async saveTab(tab: Tab, saveAs = false, confirming = false): Promise<boolean> {
    if (this.find(tab.id) !== tab || tab.busy || tab.loading || this.modal || (this.blocked && !confirming)) {
      return false;
    }
    const needsDialog = saveAs || !tab.path || !tab.hash;
    if (needsDialog && (this.openingPaths || this.tabs.some((other) => other.loading))) {
      this.notify("Please wait for the drawing to open");
      return false;
    }
    tab.busy = true;
    if (needsDialog) {
      this.modal = true;
    }
    this.cancelRecovery(tab);
    this.publish();
    try {
      // Blurring an in-progress text edit lets Excalidraw commit its last
      // changes before the immutable save snapshot is captured.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      const data = tab.editor?.read();
      const content = data?.content ?? tab.content;
      if (content === null) {
        this.notify("The drawing is still loading");
        return false;
      }
      const result = needsDialog
        ? await this.host.saveDialog({
          tabId: tab.id, suggestedPath: tab.path, suggestedName: tab.title, content,
          otherPaths: this.tabs.flatMap((other) => other !== tab && other.canonicalPath ? [other.canonicalPath] : []),
        })
        : await this.host.save({ tabId: tab.id, path: tab.path!, content, expectedHash: tab.hash });
      if (result.cancelled) {
        return false;
      }
      if (!result.ok || !result.meta) {
        throw new Error(result.error ?? "Save failed");
      }
      const { path, canonicalPath, hash, name } = result.meta;
      Object.assign(tab, { path, canonicalPath, hash, title: name, mode: "clean" });
      tab.saved = data?.snapshot ?? null;
      tab.dirty = false;
      this.updateRecent(result.recent);
      let warning = false;
      try {
        await this.clearSnapshot(tab);
      } catch {
        warning = true;
      }
      this.refreshSnapshot(tab);
      this.queueSession();
      this.notify(warning ? "Drawing saved, but recovery could not be cleared" : `${tab.title} saved`);
      return !tab.dirty;
    } catch (error) {
      this.notify(String(error), 4500);
      return false;
    } finally {
      tab.busy = false;
      if (needsDialog) {
        this.modal = false;
      }
      this.scheduleRecovery(tab);
      this.publish();
      this.focusActive();
      this.afterOperation();
    }
  }

  async openDialog(): Promise<void> {
    if (!this.ready || this.blocked || this.openingPaths) {
      return;
    }
    this.modal = true;
    this.publish();
    let selected: Tab | undefined;
    try {
      const result = await this.host.openDialog(this.active?.path ?? null);
      if (!result.cancelled) {
        if (!result.ok) {
          throw new Error(result.error ?? "Open failed");
        }
        for (const doc of result.docs ?? []) {
          selected = this.addDocument(doc);
        }
        this.updateRecent(result.recent);
        if (result.errors?.length) {
          this.notify(result.errors.join("\n"), 5000);
        }
      }
    } catch (error) {
      this.notify(String(error), 4000);
    } finally {
      this.modal = false;
      this.publish();
      if (selected) {
        this.select(selected.id);
      } else {
        this.focusActive();
      }
      this.afterOperation();
    }
  }

  queueOpenPath(path: string): void {
    this.incomingPaths.push(path);
    this.drainIncoming();
  }

  private drainIncoming(): void {
    if (!this.ready || this.blocked || this.openingPaths || !this.incomingPaths.length) {
      return;
    }
    this.openingPaths = true;
    void (async () => {
      let selected: Tab | undefined;
      try {
        while (this.incomingPaths.length && !this.blocked) {
          const path = this.incomingPaths.shift()!;
          try {
            const existing = this.tabs.find((tab) => tab.path === path);
            if (existing) {
              selected = existing;
              continue;
            }
            const result = await this.host.openPath(path);
            if (!result.ok || !result.doc) {
              throw new Error(result.error ?? "Open failed");
            }
            this.updateRecent(result.recent);
            selected = this.addDocument(result.doc);
          } catch (error) {
            this.notify(String(error), 4000);
          }
        }
      } finally {
        this.openingPaths = false;
        if (selected && !this.blocked) {
          this.select(selected.id);
        } else if (selected) {
          this.publish();
          this.queueSession();
        }
        this.afterOperation();
      }
    })();
  }

  private afterOperation(): void {
    if (this.quitAfterBusy && !this.openingPaths && !this.modal && !this.confirming && !this.tabs.some((tab) => tab.busy)) {
      const update = this.quitAfterBusy === "update";
      this.quitAfterBusy = null;
      this.requestQuit(update);
    } else {
      this.drainIncoming();
    }
  }

  requestClose(id: string): void {
    const tab = this.find(id);
    if (tab) this.requestCloseTabs([tab]);
  }

  requestCloseOthers(id: string): void {
    if (!this.find(id)) return;
    this.requestCloseTabs(this.tabs.filter((tab) => tab.id !== id));
  }

  private requestCloseTabs(tabs: Tab[]): void {
    if (this.blocked || !tabs.length) {
      return;
    }
    if (tabs.some((tab) => tab.busy)) {
      this.notify("Please wait for the drawing to finish saving");
      return;
    }
    for (const tab of tabs) {
      this.refreshSnapshot(tab);
    }
    this.beginClose({ ids: tabs.map((tab) => tab.id), quit: false });
  }

  requestUpdate(): void {
    if (!this.settingsOpen) return;
    this.quitAfterBusy = "update";
    this.closeSettings();
  }

  requestQuit(update = false): void {
    if (this.quitting || this.pendingClose) {
      return;
    }
    if (!this.ready) {
      this.host.forceQuit();
      return;
    }
    if (this.modal || this.openingPaths || this.tabs.some((tab) => tab.busy)) {
      this.quitAfterBusy ??= update ? "update" : "quit";
      return;
    }
    for (const tab of this.tabs) {
      this.refreshSnapshot(tab);
    }
    this.beginClose({ ids: this.tabs.map((tab) => tab.id), quit: true, update });
  }

  private beginClose(request: CloseRequest): void {
    this.pendingClose = request;
    this.publish();
    window.setTimeout(() => {
      if (this.pendingClose !== request || this.confirming) {
        return;
      }
      for (const id of request.ids) {
        const tab = this.find(id);
        if (tab) {
          this.refreshSnapshot(tab);
        }
      }
      if (!request.ids.some((id) => this.find(id)?.dirty)) {
        void this.confirmClose("discard");
      }
    }, 0);
  }

  cancelClose(): void {
    if (!this.confirming) {
      this.pendingClose = null;
      this.quitAfterBusy = null;
      this.publish();
      this.focusActive();
      this.afterOperation();
    }
  }

  async confirmClose(mode: "save" | "discard"): Promise<void> {
    const request = this.pendingClose;
    if (!request || this.confirming) {
      return;
    }
    this.confirming = true;
    this.publish();
    try {
      const tabs = request.ids.flatMap((id) => {
        const tab = this.find(id);
        return tab ? [tab] : [];
      });
      if (mode === "save") {
        for (const tab of tabs) {
          if (tab.dirty && !(await this.saveTab(tab, false, true))) {
            return;
          }
        }
      }
      for (const tab of tabs) {
        tab.busy = true;
        try {
          await this.clearSnapshot(tab);
        } finally {
          tab.busy = false;
        }
      }
      if (request.quit) {
        // Keep saved file tabs on restart. Explicitly discarded untitled
        // drawings have no disk content worth reopening.
        const session = this.session();
        session.tabs = session.tabs.filter((entry) => {
          const tab = this.find(entry.id);
          return entry.path || !tab?.dirty;
        });
        if (!session.tabs.some((entry) => entry.id === session.activeTabId)) {
          session.activeTabId = session.tabs[0]?.id ?? null;
        }
        const writeSession = this.persistSession(session);
        await (request.update ? writeSession : writeSession.catch(() => {}));
        this.quitting = true;
        if (request.update) {
          this.pendingClose = null;
          this.installingUpdate = true;
          this.publish();
          const result = await this.host.installUpdate();
          if (!result.ok) throw new Error(result.error);
        } else {
          this.host.forceQuit();
        }
      } else {
        const index = this.tabs.findIndex((tab) => tab.id === request.ids[0]);
        this.tabs = this.tabs.filter((tab) => !request.ids.includes(tab.id));
        if (!this.tabs.length) {
          this.tabs.push(this.makeTab());
        }
        if (!this.active) {
          this.activeId = this.tabs[Math.min(Math.max(index, 0), this.tabs.length - 1)].id;
        }
        this.pendingClose = null;
      }
    } catch (error) {
      if (request.update) {
        this.pendingClose = null;
        this.installingUpdate = false;
        this.quitting = false;
        this.notify(`Update failed. ${error instanceof Error ? error.message : String(error)}`, 8000);
      } else {
        this.notify(String(error), 4000);
      }
    } finally {
      this.confirming = false;
      this.publish();
      if (!this.quitting) {
        for (const tab of this.tabs) {
          if (tab.dirty && !sameDocument(tab.latest, tab.recovered)) {
            this.scheduleRecovery(tab);
          }
        }
      }
      if (!this.quitting && !this.pendingClose && this.activeId) {
        this.select(this.activeId);
      }
      this.afterOperation();
    }
  }

  reorder(id: string, targetId: string): void {
    if (this.blocked || id === targetId) {
      return;
    }
    const from = this.tabs.findIndex((tab) => tab.id === id);
    const to = this.tabs.findIndex((tab) => tab.id === targetId);
    if (from < 0 || to < 0) {
      return;
    }
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(to, 0, tab);
    this.publish();
    this.queueSession();
  }

  private cycle(direction: number): void {
    const index = this.tabs.findIndex((tab) => tab.id === this.activeId);
    if (index >= 0) {
      this.select(this.tabs[(index + direction + this.tabs.length) % this.tabs.length].id);
    }
  }

  action(action: WorkspaceAction): void {
    switch (action) {
      case "new": this.newTab(); break;
      case "open": void this.openDialog(); break;
      case "save":
      case "save-as":
        if (this.active) {
          void this.saveTab(this.active, action === "save-as");
        }
        break;
      case "close": if (this.activeId) this.requestClose(this.activeId); break;
      case "quit": this.requestQuit(); break;
      case "settings": this.openSettings(); break;
      case "next-tab": this.cycle(1); break;
      case "previous-tab": this.cycle(-1); break;
      case "presentation":
        if (this.presentation || (this.ready && !this.blocked && !this.active?.editor?.isInteracting())) {
          this.host.setPresentation(!this.presentation);
        }
        break;
    }
  }

  private waitForMcpEditor(tab: Tab): Promise<void> {
    if (tab.initialized || tab.error) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        window.clearTimeout(timeout);
        unsubscribe();
        resolve();
      };
      const timeout = window.setTimeout(finish, 5000);
      const unsubscribe = this.subscribe(() => {
        if (tab.initialized || tab.error || this.find(tab.id) !== tab || this.blocked) finish();
      });
    });
  }

  async handleMcp(request: McpRequest): Promise<McpReply> {
    const ok = (value: unknown): McpReply => ({ ok: true, text: JSON.stringify(value) });
    const tabInfo = ({ id, title, path, dirty }: Tab) => ({ id, title, path, dirty });

    if (!this.ready || this.quitting) {
      return { ok: false, error: "The Drawium workspace is unavailable." };
    }
    switch (request.tool) {
      case "list_tabs":
        return ok({ activeTabId: this.activeId, tabs: this.tabs.map(tabInfo) });
      case "get_scene": {
        const tab = this.find(request.tabId ?? this.activeId);
        if (!tab) return { ok: false, error: "Drawing tab not found." };
        let content = tab.editor?.read()?.content ?? tab.content;
        if (content === null && !tab.initialized && tab.path) {
          const result = await this.host.openPath(tab.path, false);
          if (this.find(tab.id) !== tab) return { ok: false, error: "The tab was closed." };
          content = tab.editor?.read()?.content ?? tab.content ?? result.doc?.content ?? null;
          if (content === null && result.error) return { ok: false, error: result.error };
        }
        return content === null ? { ok: false, error: "The editor is still loading." } : { ok: true, text: content };
      }
      case "open_drawing": {
        if (this.blocked) return { ok: false, error: "Finish the open Drawium dialog first." };
        const existing = this.tabs.find((tab) => tab.path === request.path);
        if (existing) {
          this.select(existing.id);
          return ok(tabInfo(existing));
        }
        const result = await this.host.openPath(request.path);
        if (!result.ok || !result.doc) return { ok: false, error: result.error ?? "Could not open drawing." };
        if (this.blocked) return { ok: false, error: "Finish the open Drawium dialog first." };
        this.updateRecent(result.recent);
        const tab = this.addDocument(result.doc);
        this.select(tab.id);
        return ok(tabInfo(tab));
      }
      case "start_drawing": {
        const tab = this.newTab(request.title);
        if (!tab) return { ok: false, error: "Finish the open Drawium dialog first." };
        return ok({ tabId: tab.id, title: tab.title });
      }
      case "add_elements": {
        if (this.blocked) return { ok: false, error: "Finish the open Drawium dialog first." };
        const tab = this.find(request.tabId);
        if (!tab) return { ok: false, error: "Drawing tab not found." };
        if (!tab.mounted) return { ok: false, error: "Open the tab in Drawium before adding elements." };
        await this.waitForMcpEditor(tab);
        if (this.find(tab.id) !== tab) return { ok: false, error: "The tab was closed." };
        if (this.blocked || tab.busy) return { ok: false, error: "The drawing is busy. Try this step again shortly." };
        if (!tab.initialized || !tab.editor) return { ok: false, error: tab.error ?? "The drawing is still loading." };
        const addedIds = tab.editor.addElements(request.elements, request.follow ?? true);
        this.refreshSnapshot(tab);
        return ok({ tabId: tab.id, addedIds });
      }
      case "create_drawing": {
        const { serializeDiagram } = await import("./mcp-drawing");
        if (this.blocked) return { ok: false, error: "Finish the open Drawium dialog first." };
        const content = serializeDiagram(request.elements);
        const tab = this.importDrawing(content, request.title);
        return tab ? ok(tabInfo(tab)) : { ok: false, error: "The Drawium workspace is closing." };
      }
    }
  }

  private importDrawing(content: string, title?: string): Tab | undefined {
    if (this.quitting || this.pendingClose?.quit) {
      return;
    }
    const tab = this.makeTab({ content, title: title || this.untitledName(), mode: "imported", dirty: true });
    this.tabs.push(tab);
    if (this.blocked) {
      this.publish();
      this.queueSession();
    } else {
      this.select(tab.id);
    }
    // A dropped scene has no disk file yet. Preserve it even if the editor
    // has not mounted by the time the application exits unexpectedly.
    tab.writingRecovery = true;
    const generation = tab.generation;
    void this.host.saveRecovery({ tabId: tab.id, content, sourcePath: null, sourceHash: null })
      .then((result) => {
        if (!result.ok && this.find(tab.id) === tab && generation === tab.generation) {
          this.notify(`Could not save recovery for ${tab.title}`, 4000);
        }
      })
      .catch(() => {})
      .finally(() => {
        tab.writingRecovery = false;
        this.scheduleRecovery(tab);
      });
    return tab;
  }

  readonly bridge: WorkspaceBridge = {
    connect: (id, source, handle) => {
      const tab = this.fromFrame(id, source);
      if (!tab || !tab.loaded || tab.editor) {
        return null;
      }
      tab.editor = handle;
      handle.setInteractive(tab.id === this.activeId && !this.blocked && !tab.busy, tab.id === this.activeId);
      return { content: tab.content, theme: this.theme, recent: this.recent, presentation: this.presentation };
    },
    change: (id, source, snapshot) => {
      const tab = this.fromFrame(id, source);
      if (tab) {
        this.receiveChange(tab, snapshot);
      }
    },
    action: (id, source, action) => {
      const tab = this.fromFrame(id, source);
      if (tab && tab === this.active) {
        this.action(action);
      }
    },
    openPath: (id, source, path) => {
      if (this.fromFrame(id, source)) {
        this.queueOpenPath(path);
      }
    },
    importDrawing: (id, source, content, title) => {
      if (this.fromFrame(id, source)) {
        this.importDrawing(content, title);
      }
    },
    pathForFile: (id, source, file) => this.fromFrame(id, source) ? this.host.pathForFile(file) : "",
    error: (id, source, message) => {
      if (this.fromFrame(id, source)) {
        this.notify(message, 4000);
      }
    },
    failed: (id, source, message) => {
      const tab = this.fromFrame(id, source);
      if (tab) {
        tab.error = message;
        this.publish();
      }
    },
  };
}
