import { describe, expect, test } from "bun:test";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import { captureDocument, sameDocument } from "../web/document-state";

const settings = { viewBackgroundColor: "#ffffff", gridSize: 20, gridStep: 5, gridModeEnabled: false };

const element = (id: string, version = 1) => ({
  id, version, versionNonce: version, isDeleted: false, type: "rectangle",
});

function snapshot(elements: ReturnType<typeof element>[], appState = settings, files: BinaryFiles = {}) {
  return captureDocument(elements as unknown as OrderedExcalidrawElement[], appState, files);
}

describe("document change tracking", () => {
  test("detects in-place element version changes and distinct scenes with equal version sums", () => {
    const elements = [element("rectangle")];
    const saved = snapshot(elements);
    elements[0].version++;
    expect(sameDocument(saved, snapshot(elements))).toBe(false);
    expect(sameDocument(saved, snapshot([element("other")]))).toBe(false);
  });

  test("detects canvas settings and element order changes", () => {
    const elements = [element("a"), element("b")];
    const saved = snapshot(elements);
    expect(sameDocument(saved, snapshot(elements, { ...settings, viewBackgroundColor: "#222222" }))).toBe(false);
    expect(sameDocument(saved, snapshot(elements, { ...settings, gridModeEnabled: true }))).toBe(false);
    expect(sameDocument(saved, snapshot([...elements].reverse()))).toBe(false);
    expect(sameDocument(saved, snapshot(elements, { ...settings }))).toBe(true);
  });

  test("tracks file data changes for referenced images and ignores unrelated cached images", () => {
    const elements = [{ ...element("image"), type: "image", fileId: "file" }];
    const file = { id: "file", dataURL: "data:image/png;base64,AAA", mimeType: "image/png", created: 1 };
    const files = { file } as unknown as BinaryFiles;
    const saved = snapshot(elements, settings, files);
    expect(sameDocument(saved, snapshot(elements, settings, { ...files, unrelated: files.file }))).toBe(true);
    file.dataURL = "data:image/png;base64,BBB";
    expect(sameDocument(saved, snapshot(elements, settings, files))).toBe(false);
    expect(sameDocument(saved, snapshot(elements, settings, {}))).toBe(false);
  });
});
