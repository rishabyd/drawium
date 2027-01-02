import { expect, test } from "bun:test";
import { scheduleCanvasPaint, setCanvasVisible } from "../web/canvas-frames";

test("canvas paints follow refresh up to 120 Hz, coalesce by layer and pause in hidden tabs", async () => {
  const names = ["document", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const previous = names.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const timeline = { currentTime: 0 };
  let callback: FrameRequestCallback | undefined;
  const canvas = { isConnected: true } as HTMLCanvasElement;
  const overlay = { isConnected: true } as HTMLCanvasElement;
  const values: number[] = [];
  const paint = (config: { canvas: HTMLCanvasElement; value: number }) => values.push(config.value);
  function tick(time: number) {
    timeline.currentTime = time;
    const run = callback;
    callback = undefined;
    run?.(time);
  }

  try {
    Object.defineProperties(globalThis, {
      document: { configurable: true, value: { timeline } },
      requestAnimationFrame: { configurable: true, value: (run: FrameRequestCallback) => {
        callback = run;
        return 1;
      } },
      cancelAnimationFrame: { configurable: true, value: () => { callback = undefined; } },
    });
    for (const hz of [60, 120, 144, 240]) {
      const start = timeline.currentTime + 100;
      values.length = 0;
      for (let i = 0; i < hz; i++) {
        tick(start + 1000 * i / hz);
        scheduleCanvasPaint(paint, { canvas, value: i });
        await Promise.resolve();
      }
      expect(values.length).toBe(Math.min(hz, 120));
    }
    setCanvasVisible(false);
    values.length = 0;
    scheduleCanvasPaint(paint, { canvas, value: 1 });
    scheduleCanvasPaint(paint, { canvas: overlay, value: 2 });
    scheduleCanvasPaint(paint, { canvas, value: 3 });
    await Promise.resolve();
    expect(callback).toBeUndefined();
    setCanvasVisible(true);
    tick(timeline.currentTime + 100);
    expect(values).toEqual([3, 2]);
    expect(callback).toBeUndefined();
  } finally {
    names.forEach((key, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});
