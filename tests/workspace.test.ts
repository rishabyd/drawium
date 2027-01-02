import { describe, expect, test } from "bun:test";
import { Workspace } from "../web/workspace";
import type { DocumentSnapshot } from "../web/document-state";
import type { EditorHandle } from "../web/editor-bridge";
import { defaultSettings } from "../settings";

const content = JSON.stringify({ type: "excalidraw", version: 2, elements: [] });
const doc = (name: string): DrawiumDoc => ({
  path: `/tmp/${name}.excalidraw`, canonicalPath: `/tmp/${name}.excalidraw`,
  name: `${name}.excalidraw`, content, hash: `hash-${name}`, size: content.length,
});
const snapshot = (elements: string): DocumentSnapshot => ({ elements, settings: "settings", files: new Map() });

async function until(condition: () => boolean): Promise<void> {
  for (let attempts = 0; attempts < 50; attempts++) {
    if (condition()) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("Workspace operation did not complete");
}

// Only zero-delay UI work runs during these tests. Recovery persistence itself
// is tested with real files in fs.test.ts, without waiting on the debounce.
async function withWorkspace(
  testCase: (workspace: Workspace, host: DrawiumHost, cleared: string[]) => Promise<void>,
  startup: Partial<DrawiumInitResult> = {},
) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  let timerId = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      setTimeout(callback: () => void, delay: number) {
        if (delay === 0) queueMicrotask(callback);
        return ++timerId;
      },
      clearTimeout() {},
    },
  });
  const cleared: string[] = [];
  const host = {
    init: async () => ({
      docs: [doc("a"), doc("b")], openErrors: [], session: { tabs: [], activeTabId: null },
      recoveries: [], recent: [], settings: defaultSettings, appVersion: "0.0.3", presentation: false, ...startup,
    }),
    openPath: async () => ({ ok: true, doc: { ...doc("a"), path: "/tmp/alias.excalidraw" } }),
    rendererReady() {}, setTitle() {}, setThemeBg() {},
    saveSession: async () => ({ ok: true }),
    saveSettings: async () => ({ ok: true }),
    clearRecovery: async (id: string) => { cleared.push(id); return { ok: true }; },
  } as unknown as DrawiumHost;
  try {
    const workspace = new Workspace(host);
    await workspace.init();
    await testCase(workspace, host, cleared);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

function connectEditor(workspace: Workspace, id: string, setTheme: EditorHandle["setTheme"] = () => {}) {
  const source = {} as Window;
  let current = snapshot("original");
  let currentContent = content;
  const handle: EditorHandle = {
    read: () => ({ content: currentContent, snapshot: current }), snapshot: () => current,
    addElements: () => [],
    focus() {}, isInteracting: () => false, setInteractive() {}, setPresentation() {}, setRecent() {},
    setTheme,
  };
  workspace.attachFrame(id, { contentWindow: source } as HTMLIFrameElement);
  expect(workspace.bridge.connect(id, source, handle)).not.toBeNull();
  workspace.bridge.change(id, source, current);
  return (value: string, nextContent = content) => {
    current = snapshot(value);
    currentContent = nextContent;
    workspace.bridge.change(id, source, current);
  };
}

describe("tab workspace", () => {
  test("an update waits for the save decision and leaves the workspace usable on failure", async () => {
    await withWorkspace(async (workspace, host) => {
      const [tab] = workspace.getView().tabs;
      workspace.select(tab.id);
      connectEditor(workspace, tab.id)("unsaved");
      const steps: string[] = [];
      host.installUpdate = async () => {
        steps.push("install");
        expect(workspace.getView().installingUpdate).toBe(true);
        return { ok: false, error: "Download failed" };
      };
      host.save = async () => {
        steps.push("save");
        return { ok: true, meta: doc("a") };
      };
      workspace.action("settings");
      workspace.requestUpdate();
      expect(workspace.getView().confirmation?.update).toBe(true);
      expect(steps).toEqual([]);
      workspace.cancelClose();
      expect(workspace.getView().tabs[0].dirty).toBe(true);

      workspace.action("settings");
      workspace.requestUpdate();
      await workspace.confirmClose("save");
      expect(steps).toEqual(["save", "install"]);
      expect(workspace.getView().installingUpdate).toBe(false);
      expect(workspace.getView().modal).toBe(false);
      expect(workspace.getView().toast).toBe("Update failed. Download failed");
    });
  });

  test("closing other tabs prompts for unsaved changes and keeps the tab the menu opened on", async () => {
    await withWorkspace(async (workspace, _host, cleared) => {
      const [a, b, c] = workspace.getView().tabs;
      workspace.select(a.id);
      connectEditor(workspace, a.id)("edited-a");
      workspace.requestCloseOthers(b.id);
      expect(workspace.getView().confirmation?.names).toEqual([a.title]);
      workspace.cancelClose();
      expect(workspace.getView().tabs.map((tab) => tab.id)).toEqual([a.id, b.id, c.id]);
      expect(cleared).toEqual([]);

      workspace.requestCloseOthers(b.id);
      await workspace.confirmClose("discard");
      expect(workspace.getView().tabs.map((tab) => tab.id)).toEqual([b.id]);
      expect(workspace.getView().activeId).toBe(b.id);
      expect(cleared).toEqual([a.id, c.id]);
    }, { docs: [doc("a"), doc("b"), doc("c")] });
  });

  test("a completed save updates its original tab even after switching tabs", async () => {
    await withWorkspace(async (workspace, host, cleared) => {
      const [a, b] = workspace.getView().tabs;
      connectEditor(workspace, a.id)("edited-a");
      connectEditor(workspace, b.id)("edited-b");
      workspace.select(a.id);
      let complete: ((result: DrawiumSaveResult) => void) | undefined;
      host.save = (payload) => {
        expect(payload.tabId).toBe(a.id);
        expect(payload.path).toBe(doc("a").path);
        return new Promise((resolve) => { complete = resolve; });
      };
      workspace.action("save");
      await until(() => Boolean(complete));
      workspace.select(b.id);
      complete!({ ok: true, meta: { ...doc("a"), hash: "new-hash" } });
      await until(() => !workspace.getView().tabs.find((tab) => tab.id === a.id)!.busy);
      expect(workspace.getView().activeId).toBe(b.id);
      expect(workspace.getView().tabs.map((tab) => tab.dirty)).toEqual([false, true]);
      expect(cleared).toEqual([a.id]);
    });
  });

  test("opening an alias focuses the dirty tab and closing another tab clears only its recovery", async () => {
    await withWorkspace(async (workspace, _host, cleared) => {
      const [a, b] = workspace.getView().tabs;
      connectEditor(workspace, a.id)("edited-a");
      connectEditor(workspace, b.id)("edited-b");
      workspace.queueOpenPath("/tmp/alias.excalidraw");
      await until(() => workspace.getView().activeId === a.id);
      expect(workspace.getView().tabs.map((tab) => tab.id)).toEqual([a.id, b.id]);
      workspace.reorder(b.id, a.id);
      expect(workspace.getView().tabs.map((tab) => tab.id)).toEqual([b.id, a.id]);
      workspace.requestClose(b.id);
      expect(workspace.getView().confirmation?.names).toEqual([b.title]);
      workspace.cancelClose();
      expect(workspace.getView().tabs.every((tab) => tab.dirty)).toBe(true);
      workspace.requestClose(b.id);
      await workspace.confirmClose("discard");
      expect(workspace.getView().tabs.map((tab) => [tab.id, tab.dirty])).toEqual([[a.id, true]]);
      expect(cleared).toEqual([b.id]);
    });
  });

  test("MCP reads live edits and reopens an existing tab without touching the file", async () => {
    await withWorkspace(async (workspace, host) => {
      const [a, b] = workspace.getView().tabs;
      const edited = JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "unsaved" }] });
      connectEditor(workspace, a.id)("edited-a", edited);
      workspace.select(b.id);
      host.openPath = async () => { throw new Error("The original file is unavailable"); };

      const opened = await workspace.handleMcp({ tool: "open_drawing", path: doc("a").path });
      expect(opened.ok && JSON.parse(opened.text).id).toBe(a.id);
      expect(workspace.getView().activeId).toBe(a.id);
      expect(await workspace.handleMcp({ tool: "get_scene" })).toEqual({ ok: true, text: edited });
      expect(workspace.getView().tabs.map((tab) => tab.id)).toEqual([a.id, b.id]);
    });
  });

  test("blank startup skips clean session tabs and still opens recoveries and requested files", async () => {
    await withWorkspace(async (workspace) => {
      expect(workspace.getView().tabs.map(({ title, dirty }) => [title, dirty])).toEqual([
        ["recovered.excalidraw", true], ["b.excalidraw", false],
      ]);
      expect(workspace.getView().activeId).toBe(workspace.getView().tabs[1].id);
    }, {
      docs: [doc("b")],
      settings: { ...defaultSettings, restoreTabs: false },
      session: { activeTabId: "old", tabs: [
        { id: "old", title: "old.excalidraw", path: doc("old").path, canonicalPath: doc("old").canonicalPath },
        { id: "recovered", title: "recovered.excalidraw", path: null, canonicalPath: null },
      ] },
      recoveries: [{ tabId: "recovered", content, sourcePath: null, canonicalPath: null, sourceHash: null, savedAt: 1 }],
    });
  });

  test("saved appearance applies to all live editors and follows system changes in System mode", async () => {
    await withWorkspace(async (workspace) => {
      const themes = workspace.getView().tabs.map((tab) => {
        const received: string[] = [];
        connectEditor(workspace, tab.id, (theme) => received.push(theme));
        return received;
      });
      workspace.action("settings");
      await workspace.saveSettings({ ...defaultSettings, appearance: "light" });
      expect(workspace.getView().settingsOpen).toBe(false);
      expect(workspace.getView().theme).toBe("light");
      workspace.setSystemTheme("dark");
      expect(themes).toEqual([["light"], ["light"]]);
      workspace.action("settings");
      await workspace.saveSettings(defaultSettings);
      workspace.setSystemTheme("light");
      expect(themes).toEqual([["light", "dark", "light"], ["light", "dark", "light"]]);
      expect(workspace.getView().tabs.every((tab) => !tab.dirty)).toBe(true);
    });
  });
});
