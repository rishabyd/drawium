// Each editor runs in its own frame. Keep the latest paint for each canvas,
// without throttling input, scene updates, or offscreen export rendering.
const interval = 1000 / 120;
const pending = new Map<HTMLCanvasElement, () => void>();
let nextPaint = 0;
let frame: number | null = null;
let visible = true;
let queued = false;

function flush(time: number) {
  frame = null;
  if (!visible || !pending.size) return;
  // Allow for timestamp rounding. Carry fractional refresh intervals forward
  // (e.g. 144 Hz), but never accumulate credits across missed frames.
  if (time + 0.15 < nextPaint) {
    frame = requestAnimationFrame(flush);
    return;
  }
  nextPaint = (time >= nextPaint + interval ? time : nextPaint) + interval;
  const paints = Array.from(pending.values());
  pending.clear();
  for (const paint of paints) paint();
}

export function scheduleCanvasPaint<T extends { canvas: HTMLCanvasElement }>(
  render: (config: T) => void, config: T,
) {
  pending.set(config.canvas, () => {
    if (config.canvas.isConnected) render(config);
  });
  if (!visible || queued || frame !== null) return;
  // React runs the layer effects together. Paint in the current refresh
  // when there is budget, without waiting another frame for the first input.
  queued = true;
  queueMicrotask(() => {
    queued = false;
    if (frame === null) flush(Number(document.timeline.currentTime ?? performance.now()));
  });
}

export function setCanvasVisible(value: boolean) {
  visible = value;
  if (!visible && frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  if (visible && pending.size && frame === null) frame = requestAnimationFrame(flush);
}

interface Overlay {
  canvas: HTMLCanvasElement;
  appState: import("@excalidraw/excalidraw/types").InteractiveCanvasAppState;
  selectedElements: readonly unknown[];
  visibleElements: readonly unknown[];
  elementsMap: unknown;
  renderConfig: { renderScrollbars: boolean };
  callback(result: { atLeastOneVisibleElement: boolean; elementsMap: unknown }): void;
}

// Panning an unselected scene otherwise clears a transparent, full-window
// canvas on every frame. Clear once after any selection or guide disappears.
export function paintOverlay(render: (config: Overlay) => void, config: Overlay) {
  const { canvas, appState: state, selectedElements, renderConfig } = config;
  const blank = !selectedElements.length && !state.selectionElement && !state.editingGroupId &&
    !state.editingLinearElement && !state.selectedLinearElement && !state.editingTextElement &&
    !state.frameToHighlight && !state.elementsToHighlight && !state.croppingElementId &&
    !state.suggestedBindings.length && !state.searchMatches.length && !state.snapLines.length &&
    !state.collaborators.size && !renderConfig.renderScrollbars;
  // Keep pointer hit testing active while allowing the compositor to skip
  // the transparent layer and its full-size dark theme filter.
  const wasBlank = canvas.style.opacity === "0";
  if (blank && wasBlank) {
    config.callback({ atLeastOneVisibleElement: config.visibleElements.length > 0, elementsMap: config.elementsMap });
    return;
  }
  render(config);
  if (blank !== wasBlank) canvas.style.opacity = blank ? "0" : "";
}
