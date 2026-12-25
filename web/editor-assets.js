(() => {
  window.EXCALIDRAW_ASSET_PATH = "/assets/";
  // Excalidraw unconditionally appends an https://esm.sh/ fallback to every
  // FontFace src list; Chromium checks CSP on every url() at construction time.
  // Strip the remote fallback when the local drawium:// URL is already present.
  const NativeFontFace = window.FontFace;
  if (typeof NativeFontFace === "function") {
    class LocalFontFace extends NativeFontFace {
      constructor(family, source, descriptors) {
        if (typeof source === "string" && source.includes("drawium://")) {
          source = source.replace(
            /,\s*url\(\s*['"]?https:\/\/esm\.sh\/[^)]*['"]?\s*\)(?:\s*format\([^)]*\))?/g,
            "",
          );
        }
        super(family, source, descriptors);
      }
    }
    window.FontFace = LocalFontFace;
  }
})();
