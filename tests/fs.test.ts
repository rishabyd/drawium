import { describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConflictError,
  clearRecovery,
  clearTabRecovery,
  loadRecentFiles,
  loadRecovery,
  loadSession,
  loadSettings,
  loadTabRecoveries,
  normalizeSavePath,
  pushRecentFile,
  readDocument,
  readDocumentAsync,
  saveDocument,
  saveDocumentAsync,
  saveRecovery,
  saveRecoveryAsync,
  saveSessionAsync,
  saveSettings,
  saveTabRecoveryAsync,
  xdgPaths,
} from "../electron/fs";

const FIXTURE = readFileSync(join(import.meta.dir, "..", "fixtures", "scene.excalidraw"), "utf8");

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "drawium-test-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("drawium local file storage", () => {
  test("MCP requires an explicit opt-in and persists across settings loads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-settings-"));
    try {
      const paths = xdgPaths({ HOME: dir });
      expect(loadSettings(paths).mcpEnabled).toBe(false);
      const settings = { appearance: "dark", appScale: 100, restoreTabs: false } as const;
      await saveSettings(paths, { ...settings, mcpEnabled: true });
      expect(loadSettings(paths)).toEqual({ ...settings, mcpEnabled: true });
      await saveSettings(paths, { ...settings, mcpEnabled: false });
      expect(loadSettings(paths).mcpEnabled).toBe(false);
      for (const legacy of [settings, { ...settings, mcpEnabled: "true" }]) {
        writeFileSync(paths.settingsFile, JSON.stringify(legacy));
        expect(loadSettings(paths)).toEqual({ ...settings, mcpEnabled: false });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists app scaling and defaults to 100% for older or invalid settings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-scale-"));
    try {
      const paths = xdgPaths({ HOME: dir });
      const settings = loadSettings(paths);
      expect(settings.appScale).toBe(100);
      await saveSettings(paths, { ...settings, appScale: 125 });
      expect(loadSettings(paths).appScale).toBe(125);
      await expect(saveSettings(paths, { ...settings, appScale: 124 })).rejects.toThrow("Invalid settings");
      expect(loadSettings(paths).appScale).toBe(125);
      for (const legacy of [{}, { appScale: 0 }]) {
        writeFileSync(paths.settingsFile, JSON.stringify(legacy));
        expect(loadSettings(paths).appScale).toBe(100);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("preserves full .excalidraw JSON payload verbatim across save/open", () => {
    withTempDir((dir) => {
      const input = join(dir, "input.excalidraw");
      const output = join(dir, "output.excalidraw");
      writeFileSync(input, FIXTURE, "utf8");
      const loaded = readDocument(input);
      const meta = saveDocument(output, loaded.content, null, false);
      const reloaded = readDocument(meta.path);
      expect(JSON.parse(reloaded.content)).toEqual(JSON.parse(FIXTURE));
      expect(reloaded.hash).toBe(meta.hash);
    });
  });

  test("normalizes extensionless save paths and rejects non-.excalidraw extensions", () => {
    expect(normalizeSavePath("/tmp/diagram")).toBe("/tmp/diagram.excalidraw");
    expect(normalizeSavePath("/tmp/diagram.excalidraw")).toBe("/tmp/diagram.excalidraw");
    expect(() => normalizeSavePath("/tmp/diagram.json")).toThrow();
    expect(() => normalizeSavePath("   ")).toThrow();
  });

  test("detects external file modifications via SHA-256 hash", () => {
    withTempDir((dir) => {
      const file = join(dir, "drawing.excalidraw");
      const meta = saveDocument(file, FIXTURE);
      const modified = JSON.parse(FIXTURE);
      modified.appState.viewBackgroundColor = "#fefefe";
      writeFileSync(file, `${JSON.stringify(modified, null, 2)}\n`, "utf8");
      expect(() => saveDocument(file, FIXTURE, meta.hash, false)).toThrow(ConflictError);
      // Force save succeeds.
      const forced = saveDocument(file, FIXTURE, meta.hash, true);
      expect(forced.hash).toBe(meta.hash);
    });
  });

  test("manages XDG recovery and recent files cleanly", () => {
    withTempDir((dir) => {
      const paths = xdgPaths({
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, "cfg"),
        XDG_STATE_HOME: join(dir, "state"),
        XDG_DATA_HOME: join(dir, "data"),
      });
      expect(loadRecovery(paths)).toBeNull();
      saveRecovery(paths, FIXTURE, "/tmp/demo.excalidraw");
      const recovered = loadRecovery(paths);
      expect(recovered).not.toBeNull();
      expect(recovered?.sourcePath).toBe("/tmp/demo.excalidraw");
      expect(JSON.parse(recovered!.content)).toEqual(JSON.parse(FIXTURE));
      clearRecovery(paths);
      expect(loadRecovery(paths)).toBeNull();

      const recent = pushRecentFile(paths, "/tmp/a.excalidraw");
      expect(recent).toEqual(["/tmp/a.excalidraw"]);
      pushRecentFile(paths, "/tmp/b.excalidraw");
      pushRecentFile(paths, "/tmp/a.excalidraw");
      expect(loadRecentFiles(paths)).toEqual(["/tmp/a.excalidraw", "/tmp/b.excalidraw"]);
    });
  });

  test("rejects invalid JSON or non-excalidraw documents", () => {
    withTempDir((dir) => {
      const file = join(dir, "bad.excalidraw");
      expect(() => saveDocument(file, "{broken")).toThrow();
      expect(() => saveDocument(file, JSON.stringify({ type: "other", version: 2, elements: [] }))).toThrow();
    });
  });

  test("async open, save, conflict check, and recovery work cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-async-test-"));
    try {
      const paths = xdgPaths({
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, "cfg"),
        XDG_STATE_HOME: join(dir, "state"),
        XDG_DATA_HOME: join(dir, "data"),
      });
      const file = join(dir, "async.excalidraw");
      const meta = await saveDocumentAsync(file, FIXTURE);
      const loaded = await readDocumentAsync(meta.path);
      expect(loaded.hash).toBe(meta.hash);
      expect(JSON.parse(loaded.content)).toEqual(JSON.parse(FIXTURE));

      const modified = JSON.parse(FIXTURE);
      modified.appState.viewBackgroundColor = "#121212";
      writeFileSync(file, `${JSON.stringify(modified, null, 2)}\n`, "utf8");
      await expect(saveDocumentAsync(file, FIXTURE, meta.hash, false)).rejects.toThrow(ConflictError);

      await saveRecoveryAsync(paths, FIXTURE, file);
      expect(loadRecovery(paths)?.sourcePath).toBe(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("concurrent saves through aliases cannot both overwrite the same original", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-concurrent-test-"));
    try {
      const file = join(dir, "drawing.excalidraw");
      const link = join(dir, "alias.excalidraw");
      const original = await saveDocumentAsync(file, FIXTURE);
      symlinkSync(file, link);
      const first = JSON.stringify({ ...JSON.parse(FIXTURE), appState: { viewBackgroundColor: "#fefefe" } });
      const second = JSON.stringify({ ...JSON.parse(FIXTURE), appState: { viewBackgroundColor: "#121212" } });
      const results = await Promise.allSettled([
        saveDocumentAsync(file, first, original.hash),
        saveDocumentAsync(link, second, original.hash),
      ]);
      expect(results[0].status).toBe("fulfilled");
      expect(results[1].status).toBe("rejected");
      if (results[1].status === "rejected") {
        expect(results[1].reason).toBeInstanceOf(ConflictError);
      }
      expect(JSON.parse(readFileSync(link, "utf8"))).toEqual(JSON.parse(first));
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("saving through a link preserves the link and the target's private permissions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-permissions-test-"));
    try {
      const file = join(dir, "drawing.excalidraw");
      const link = join(dir, "alias.excalidraw");
      const original = saveDocument(file, FIXTURE);
      chmodSync(file, 0o600);
      symlinkSync(file, link);
      const changed = JSON.stringify({ ...JSON.parse(FIXTURE), elements: [] });
      const saved = await saveDocumentAsync(link, changed, original.hash);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readDocument(file).hash).toBe(saved.hash);
      saveDocument(link, FIXTURE, saved.hash);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("clearing recovery invalidates an in-flight write and accepts subsequent snapshots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-recovery-race-"));
    try {
      const paths = xdgPaths({ HOME: dir });
      const file = join(dir, "drawing.excalidraw");
      const pending = saveRecoveryAsync(paths, FIXTURE, file, "old-hash");
      expect(clearRecovery(paths)).toBe(true);
      await expect(pending).rejects.toThrow("superseded");
      expect(loadRecovery(paths)).toBeNull();
      await saveRecoveryAsync(paths, FIXTURE, file, "new-hash");
      expect(loadRecovery(paths)?.sourceHash).toBe("new-hash");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("recovery retains the original hash and protects subsequent external edits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-recovery-hash-"));
    try {
      const paths = xdgPaths({ HOME: dir });
      const file = join(dir, "drawing.excalidraw");
      const original = await saveDocumentAsync(file, FIXTURE);
      const recoveredContent = JSON.stringify({ ...JSON.parse(FIXTURE), elements: [] });
      await saveRecoveryAsync(paths, recoveredContent, file, original.hash);
      const recovered = loadRecovery(paths)!;
      expect(recovered.sourceHash).toBe(original.hash);
      const external = JSON.stringify({ ...JSON.parse(FIXTURE), appState: { viewBackgroundColor: "#ff0000" } });
      writeFileSync(file, external);
      await expect(saveDocumentAsync(file, recovered.content, recovered.sourceHash)).rejects.toThrow(ConflictError);
      expect(readFileSync(file, "utf8")).toBe(external);
      writeFileSync(paths.recoveryFile, JSON.stringify({ content: FIXTURE, sourcePath: file, savedAt: 1 }));
      expect(loadRecovery(paths)?.sourceHash).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("tab recovery writes and clears stay isolated across documents", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-tab-recovery-"));
    try {
      const paths = xdgPaths({ HOME: dir });
      const a = crypto.randomUUID();
      const b = crypto.randomUUID();
      await Promise.all([
        saveTabRecoveryAsync(paths, a, FIXTURE, "/tmp/a.excalidraw", "hash-a"),
        saveTabRecoveryAsync(paths, b, FIXTURE, "/tmp/b.excalidraw", "hash-b"),
      ]);
      expect(loadTabRecoveries(paths).map((item) => item.tabId).sort()).toEqual([a, b].sort());
      const write = saveTabRecoveryAsync(paths, a, FIXTURE, "/tmp/a.excalidraw", "hash-a");
      expect(clearTabRecovery(paths, a)).toBe(true);
      await expect(write).rejects.toThrow("superseded");
      expect(loadTabRecoveries(paths).map((item) => [item.tabId, item.sourceHash])).toEqual([[b, "hash-b"]]);
      expect(() => clearTabRecovery(paths, "../recovery")).toThrow("Invalid drawing tab");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("legacy recovery is migrated once into a standalone tab", () => {
    withTempDir((dir) => {
      const paths = xdgPaths({ HOME: dir });
      saveRecovery(paths, FIXTURE, "/tmp/legacy.excalidraw", false, "original-hash");
      const [recovered] = loadTabRecoveries(paths);
      expect(recovered.sourceHash).toBe("original-hash");
      expect(recovered.sourcePath).toBe("/tmp/legacy.excalidraw");
      expect(loadRecovery(paths)).toBeNull();
      expect(loadTabRecoveries(paths)).toEqual([recovered]);
      expect(clearTabRecovery(paths, recovered.tabId)).toBe(true);
      expect(loadTabRecoveries(paths)).toEqual([]);
    });
  });

  test("workspace sessions keep tab order, active tab and latest persisted state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drawium-session-"));
    try {
      const paths = xdgPaths({ HOME: dir });
      const a = { id: crypto.randomUUID(), path: "/tmp/a.excalidraw", title: "a.excalidraw" };
      const b = { id: crypto.randomUUID(), path: null, title: "Untitled 1.excalidraw" };
      await Promise.all([
        saveSessionAsync(paths, { tabs: [a, b], activeTabId: a.id }),
        saveSessionAsync(paths, { tabs: [b, a], activeTabId: b.id }),
      ]);
      expect(loadSession(paths)).toEqual({ tabs: [b, a], activeTabId: b.id });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
