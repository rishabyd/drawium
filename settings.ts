export interface DrawiumSettings {
  appearance: "system" | "light" | "dark";
  appScale: number;
  restoreTabs: boolean;
  mcpEnabled: boolean;
}

export const appScaleOptions = [100, 125, 150] as const;

export function isAppScale(value: unknown): value is number {
  return appScaleOptions.some((scale) => scale === value);
}

export const defaultSettings: DrawiumSettings = {
  appearance: "system",
  appScale: 100,
  restoreTabs: true,
  mcpEnabled: false,
};
