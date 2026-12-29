export interface DrawiumSettings {
  appearance: "system" | "light" | "dark";
  restoreTabs: boolean;
  mcpEnabled: boolean;
}

export const defaultSettings: DrawiumSettings = {
  appearance: "system",
  restoreTabs: true,
  mcpEnabled: false,
};
