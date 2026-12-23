import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

export interface DocumentSnapshot {
  elements: string;
  settings: string;
  files: ReadonlyMap<string, { dataURL: string; mimeType: string }>;
}

// Excalidraw mutates elements in place. Capture immutable version information
// and the fields its local JSON serializer persists, without serializing images
// on every pointer movement or selection change.
export function captureDocument(
  elements: readonly OrderedExcalidrawElement[],
  appState: Pick<AppState, "viewBackgroundColor" | "gridSize" | "gridStep" | "gridModeEnabled">,
  files: BinaryFiles,
): DocumentSnapshot {
  const active = elements.filter((element) => !element.isDeleted);
  const images = new Map<string, { dataURL: string; mimeType: string }>();
  for (const element of active) {
    if (element.type === "image" && element.fileId) {
      const file = files[element.fileId];
      if (file) {
        images.set(element.fileId, { dataURL: file.dataURL, mimeType: file.mimeType });
      }
    }
  }
  return {
    elements: JSON.stringify(active.map((element) => [element.id, element.version, element.versionNonce])),
    settings: JSON.stringify([
      appState.viewBackgroundColor,
      appState.gridSize,
      appState.gridStep,
      appState.gridModeEnabled,
    ]),
    files: images,
  };
}

export function sameDocument(a: DocumentSnapshot | null, b: DocumentSnapshot | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.elements !== b.elements || a.settings !== b.settings || a.files.size !== b.files.size) {
    return false;
  }
  for (const [id, file] of a.files) {
    const other = b.files.get(id);
    if (!other || file.dataURL !== other.dataURL || file.mimeType !== other.mimeType) {
      return false;
    }
  }
  return true;
}
