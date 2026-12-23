import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConflictError,
  clearRecovery,
  loadRecentFiles,
  loadRecovery,
  normalizeSavePath,
  pushRecentFile,
  readDocument,
  readDocumentAsync,
  saveDocument,
  saveDocumentAsync,
  saveRecovery,
  saveRecoveryAsync,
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
});
