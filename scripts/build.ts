import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyLibraryRemoval, withoutLibraryPlugin } from "./without-library";

const root = resolve(import.meta.dir, "..");
const webDir = join(root, "web");
const electronDir = join(root, "electron");
const buildDir = join(root, "build");
const buildWebDir = join(buildDir, "web");
const buildElectronDir = join(buildDir, "electron");
const excalidrawProdDir = join(root, "node_modules", "@excalidraw", "excalidraw", "dist", "prod");

const args = new Set(process.argv.slice(2));
const includeCjk = !args.has("--no-cjk");

console.log("[1/3] Cleaning build directory...");
rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildWebDir, { recursive: true });
mkdirSync(join(buildWebDir, "assets"), { recursive: true });
mkdirSync(buildElectronDir, { recursive: true });

console.log("[2/3] Bundling offline Excalidraw frontend + fonts...");
const webResult = await Bun.build({
  plugins: [withoutLibraryPlugin],
  entrypoints: [join(webDir, "main.tsx"), join(webDir, "editor.tsx")],
  outdir: buildWebDir,
  target: "browser",
  format: "esm",
  minify: true,
  splitting: true,
  naming: {
    entry: "[name].js",
    chunk: "chunks/[name]-[hash].js",
    asset: "assets/[name]-[hash].[ext]",
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
});

if (!webResult.success) {
  for (const log of webResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

verifyLibraryRemoval();

const excalidrawCss = readFileSync(join(excalidrawProdDir, "index.css"), "utf8")
  .replaceAll('url("./fonts/', 'url("/assets/fonts/')
  .replaceAll("url('./fonts/", "url('/assets/fonts/")
  .replaceAll("url(./fonts/", "url(/assets/fonts/");
const shellCss = readFileSync(join(webDir, "app.css"), "utf8");
writeFileSync(join(buildWebDir, "app.css"), `${excalidrawCss}\n${shellCss}\n`, "utf8");
cpSync(join(webDir, "index.html"), join(buildWebDir, "index.html"));
cpSync(join(webDir, "editor.html"), join(buildWebDir, "editor.html"));
cpSync(join(webDir, "drawium.svg"), join(buildWebDir, "drawium.svg"));
cpSync(join(webDir, "editor-assets.js"), join(buildWebDir, "editor-assets.js"));

const fontsSrc = join(excalidrawProdDir, "fonts");
const fontsDst = join(buildWebDir, "assets", "fonts");
mkdirSync(fontsDst, { recursive: true });
for (const family of readdirSync(fontsSrc)) {
  if (!includeCjk && family === "Xiaolai") {
    continue;
  }
  cpSync(join(fontsSrc, family), join(fontsDst, family), { recursive: true });
}

console.log("[3/3] Bundling Electron main, preload, and MCP server...");
const electronResult = await Bun.build({
  entrypoints: ["main.ts", "preload.ts", "mcp-server.ts", "mcp-socket.ts"].map((entry) => join(electronDir, entry)),
  outdir: buildElectronDir,
  target: "node",
  format: "cjs",
  minify: true,
  external: ["electron"],
  naming: "[name].cjs",
});
if (!electronResult.success) {
  for (const log of electronResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

for (const [name, dependency] of [["mcp-sdk", "@modelcontextprotocol/sdk"], ["zod", "zod"]]) {
  cpSync(join(root, "node_modules", dependency, "LICENSE"), join(buildElectronDir, `${name}.LICENSE`));
}

console.log("Build complete: build/web + build/electron");
