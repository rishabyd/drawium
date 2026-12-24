import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

const excalidrawCss = readFileSync(join(excalidrawProdDir, "index.css"), "utf8")
  .replaceAll('url("./fonts/', 'url("/assets/fonts/')
  .replaceAll("url('./fonts/", "url('/assets/fonts/")
  .replaceAll("url(./fonts/", "url(/assets/fonts/");
const shellCss = readFileSync(join(webDir, "app.css"), "utf8");
writeFileSync(join(buildWebDir, "app.css"), `${excalidrawCss}\n${shellCss}\n`, "utf8");
cpSync(join(webDir, "index.html"), join(buildWebDir, "index.html"));
cpSync(join(webDir, "editor.html"), join(buildWebDir, "editor.html"));
cpSync(join(webDir, "drawium.svg"), join(buildWebDir, "drawium.svg"));

const fontsSrc = join(excalidrawProdDir, "fonts");
const fontsDst = join(buildWebDir, "assets", "fonts");
mkdirSync(fontsDst, { recursive: true });
for (const family of readdirSync(fontsSrc)) {
  if (!includeCjk && family === "Xiaolai") {
    continue;
  }
  cpSync(join(fontsSrc, family), join(fontsDst, family), { recursive: true });
}

console.log("[3/3] Bundling Electron main and preload...");
const mainResult = await Bun.build({
  entrypoints: [join(electronDir, "main.ts")],
  outdir: buildElectronDir,
  target: "node",
  format: "cjs",
  minify: true,
  external: ["electron"],
  naming: "main.cjs",
});
if (!mainResult.success) {
  for (const log of mainResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

const preloadResult = await Bun.build({
  entrypoints: [join(electronDir, "preload.ts")],
  outdir: buildElectronDir,
  target: "node",
  format: "cjs",
  minify: true,
  external: ["electron"],
  naming: "preload.cjs",
});
if (!preloadResult.success) {
  for (const log of preloadResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

console.log("Build complete: build/web + build/electron");
