export interface DrawiumSettings {
  appearance: "system" | "light" | "dark";
  restoreTabs: boolean;
}

export const defaultSettings: DrawiumSettings = {
  appearance: "system",
  restoreTabs: true,
};
