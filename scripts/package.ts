import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const distDir = join(root, "dist");
const buildDir = join(root, "build");
const electronDistDir = join(root, "node_modules", "electron", "dist");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  name: string;
  desktopName: string;
  version: string;
};

const rawArgs = process.argv.slice(2);
const flags = new Set<string>();
let levelArg: string | null = null;
for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === "--level" && i + 1 < rawArgs.length) {
    levelArg = rawArgs[++i];
  } else if (arg.startsWith("--level=")) {
    levelArg = arg.slice("--level=".length);
  } else {
    flags.add(arg);
  }
}

if (flags.has("--help") || flags.has("-h")) {
  console.log(`Usage: bun run package [options]

Options:
  --no-cjk       Omit the ~13 MB Xiaolai CJK font (outputs *-no-cjk.*)
  --all-locales  Keep all Electron locale .pak files (default: en-US.pak only)
  --zstd         Use zstd (.tar.zst, ultra level 22) instead of xz (.tar.xz)
  --gzip         Use gzip (.tar.gz) instead of xz (.tar.xz)
  --xz           Use xz (.tar.xz, default: --x86 --lzma2=preset=9e,dict=128m)
  --sfx          Emit a self-extracting single-file executable (.run)
  --level <n>    Override compression level (zstd 1-22, gzip 1-9, xz 1-9)
  --skip-build   Reuse existing build/ directory
  --keep-stage   Keep unpacked dist/<name>/ staging directory`);
  process.exit(0);
}

const noCjk = flags.has("--no-cjk");
const allLocales = flags.has("--all-locales");
const useGzip = flags.has("--gzip");
const useZstd = flags.has("--zstd");
const useXz = flags.has("--xz");
const useSfx = flags.has("--sfx");
const skipBuild = flags.has("--skip-build");
const keepStage = flags.has("--keep-stage");

if ([useGzip, useZstd, useXz].filter(Boolean).length > 1) {
  console.error("Choose at most one of --xz, --zstd, or --gzip.");
  process.exit(1);
}

const codec = useGzip ? "gzip" : useZstd ? "zstd" : "xz";
const ext = useGzip ? "tar.gz" : useZstd ? "tar.zst" : "tar.xz";
const defaultLevel = codec === "zstd" ? 22 : 9;
const level = levelArg === null ? defaultLevel : Number(levelArg);
if (
  !Number.isInteger(level) ||
  level < 1 ||
  (codec === "zstd" && level > 22) ||
  (codec !== "zstd" && level > 9)
) {
  console.error(`Invalid compression level for ${codec}: ${String(levelArg)}`);
  process.exit(1);
}

function requireBinary(bin: string, hint: string): void {
  const res = spawnSync("which", [bin], { stdio: "ignore" });
  if (res.status !== 0) {
    console.error(`Required tool '${bin}' not found. ${hint}`);
    process.exit(1);
  }
}

requireBinary("tar", "Install GNU tar.");
requireBinary(codec, `Install ${codec} or pass a different format flag.`);

const electronBin = join(electronDistDir, "electron");
if (!existsSync(electronBin)) {
  console.error(
    "Electron binary not found at node_modules/electron/dist/electron.\nRun: bun node_modules/electron/install.js",
  );
  process.exit(1);
}

const archLabel = `${process.platform}-${process.arch}`;
const bundleName = `${pkg.name}-${pkg.version}-${archLabel}`;
const artifactBase = noCjk ? `${bundleName}-no-cjk` : bundleName;
const stageDir = join(distDir, bundleName);
const archivePath = join(distDir, `${artifactBase}.${ext}`);
const sfxPath = join(distDir, `${artifactBase}.run`);
const outputPath = useSfx ? sfxPath : archivePath;
const checksumPath = `${outputPath}.sha256`;

if (!skipBuild) {
  console.log(`[1/4] Building Drawium${noCjk ? " (--no-cjk)" : ""}...`);
  const buildArgs = ["run", join(root, "scripts", "build.ts")];
  if (noCjk) {
    buildArgs.push("--no-cjk");
  }
  const buildRes = spawnSync(process.execPath, buildArgs, { cwd: root, stdio: "inherit" });
  if (buildRes.status !== 0) {
    process.exit(buildRes.status ?? 1);
  }
} else {
  console.log("[1/4] Reusing existing build/ directory...");
}

for (const required of [
  join(buildDir, "web", "index.html"),
  join(buildDir, "web", "main.js"),
  join(buildDir, "web", "editor.html"),
  join(buildDir, "web", "editor.js"),
  join(buildDir, "web", "drawium.svg"),
  join(buildDir, "electron", "main.cjs"),
  join(buildDir, "electron", "preload.cjs"),
]) {
  if (!existsSync(required)) {
    console.error(`Missing build artifact: ${required}`);
    process.exit(1);
  }
}

console.log(`[2/4] Staging runtime bundle at dist/${bundleName}...`);
mkdirSync(distDir, { recursive: true });
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });

// Copy Electron runtime files, renaming the binary to `drawium` and trimming locales by default.
for (const entry of readdirSync(electronDistDir)) {
  if (entry === "resources") {
    continue;
  }
  if (entry === "locales") {
    const srcLocales = join(electronDistDir, "locales");
    const dstLocales = join(stageDir, "locales");
    mkdirSync(dstLocales, { recursive: true });
    if (allLocales) {
      cpSync(srcLocales, dstLocales, { recursive: true });
    } else if (existsSync(join(srcLocales, "en-US.pak"))) {
      cpSync(join(srcLocales, "en-US.pak"), join(dstLocales, "en-US.pak"));
    }
    continue;
  }
  const targetName = entry === "electron" ? pkg.name : entry;
  cpSync(join(electronDistDir, entry), join(stageDir, targetName), {
    recursive: true,
    verbatimSymlinks: true,
  });
}
chmodSync(join(stageDir, pkg.name), 0o755);

// Strip debug/symbol sections from any unstripped staged ELF binaries (e.g. Electron's libvulkan.so.1).
const hasStrip = spawnSync("which", ["strip"], { stdio: "ignore" }).status === 0;
const hasReadelf = spawnSync("which", ["readelf"], { stdio: "ignore" }).status === 0;
if (hasStrip && hasReadelf) {
  for (const entry of readdirSync(stageDir)) {
    const filePath = join(stageDir, entry);
    if (!statSync(filePath).isFile()) {
      continue;
    }
    const isElfCandidate =
      entry === pkg.name ||
      entry === "chrome_crashpad_handler" ||
      entry === "chrome-sandbox" ||
      entry.includes(".so");
    if (!isElfCandidate) {
      continue;
    }
    const sec = spawnSync("readelf", ["-S", filePath], { encoding: "utf8" });
    if (sec.status === 0 && /\.debug_|\.symtab/.test(sec.stdout)) {
      const before = statSync(filePath).size;
      const stripped = spawnSync("strip", ["--strip-unneeded", filePath], { stdio: "inherit" });
      if (stripped.status !== 0) {
        console.error(`Failed to strip debug info from ${entry}`);
        process.exit(stripped.status ?? 1);
      }
      const after = statSync(filePath).size;
      console.log(
        `  Stripped debug info from ${entry}: ${(before / 1024).toFixed(0)} KiB -> ${(after / 1024).toFixed(0)} KiB`,
      );
    }
  }
}

// Ship app code under resources/app/ (without default_app.asar) so Electron runs as a packaged app.
const appDir = join(stageDir, "resources", "app");
mkdirSync(appDir, { recursive: true });
writeFileSync(
  join(appDir, "package.json"),
  `${JSON.stringify(
    {
      name: pkg.name,
      desktopName: pkg.desktopName,
      version: pkg.version,
      main: "build/electron/main.cjs",
    },
    null,
    2,
  )}\n`,
  "utf8",
);
cpSync(buildDir, join(appDir, "build"), { recursive: true });

cpSync(join(buildDir, "web", "drawium.svg"), join(stageDir, "drawium.svg"));

// Helper script inside the bundle so users can install desktop menu + .excalidraw MIME association.
const installScriptPath = join(stageDir, "install.sh");
writeFileSync(
  installScriptPath,
  `#!/usr/bin/env bash
set -euo pipefail
dir="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
DATA_HOME="\${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="\${DRAWIUM_BIN_DIR:-$HOME/.local/bin}"

mkdir -p "$BIN_DIR" "$DATA_HOME/applications" "$DATA_HOME/mime/packages"

printf '#!/usr/bin/env bash\\nexport DRAWIUM_BIN_DIR=%q\\nexport DRAWIUM_INSTALLED_DATA_HOME=%q\\nexec %q %s\\n' "$BIN_DIR" "$DATA_HOME" "$dir/drawium" '"$@"' > "$BIN_DIR/drawium"
chmod 755 "$BIN_DIR/drawium"

cat > "$DATA_HOME/mime/packages/drawium.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-excalidraw+json">
    <comment>Excalidraw drawing</comment>
    <sub-class-of type="application/json"/>
    <glob pattern="*.excalidraw"/>
  </mime-type>
</mime-info>
EOF

cat > "$DATA_HOME/applications/drawium.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Drawium
Comment=Fast offline local Excalidraw editor
Exec="$BIN_DIR/drawium" %F
Icon=$dir/drawium.svg
Terminal=false
Categories=Graphics;2DGraphics;VectorGraphics;
MimeType=application/x-excalidraw+json;
StartupWMClass=drawium
EOF

if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$DATA_HOME/mime" || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DATA_HOME/applications" || true
fi

echo "Installed Drawium launcher ($BIN_DIR/drawium) and .excalidraw desktop entry."
`,
  "utf8",
);
chmodSync(installScriptPath, 0o755);

const uninstallScriptPath = join(stageDir, "uninstall.sh");
cpSync(join(root, "uninstall.sh"), uninstallScriptPath);
chmodSync(uninstallScriptPath, 0o755);

cpSync(join(root, "install.sh"), join(stageDir, "update.sh"));
for (const file of ["file-icon.sh", "excalidraw-file-icon.svg", "excalidraw-file-icon.LICENSE"]) {
  cpSync(join(root, "scripts", file), join(stageDir, file));
}

const compressorCmd =
  codec === "xz"
    ? levelArg === null
      ? "xz --x86 --lzma2=preset=9e,dict=128m -T0"
      : `xz -${level}e -T0`
    : codec === "zstd"
      ? level >= 20
        ? `zstd --ultra -${level} -T0`
        : `zstd -${level} -T0`
      : `gzip -${level}`;

console.log(`[3/4] Compressing with ${compressorCmd}...`);
rmSync(archivePath, { force: true });
rmSync(checksumPath, { force: true });
if (useSfx) {
  rmSync(sfxPath, { force: true });
}

const tarRes = spawnSync(
  "tar",
  ["--sort=name", "-I", compressorCmd, "-cf", archivePath, "-C", distDir, bundleName],
  { stdio: "inherit" },
);
if (tarRes.status !== 0) {
  process.exit(tarRes.status ?? 1);
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead: number;
    while ((bytesRead = readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

if (useSfx) {
  console.log("[4/4] Building self-extracting executable...");
  const archiveHash12 = sha256File(archivePath).slice(0, 12);
  const stub = `#!/usr/bin/env bash
set -euo pipefail

APP_VERSION="${pkg.version}"
ARCHIVE_ID="${archiveHash12}"
CODEC="${codec}"

if ! command -v "$CODEC" >/dev/null 2>&1; then
  echo "Drawium requires '$CODEC' to extract on first launch." >&2
  exit 1
fi

BASE_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/drawium/runtime"
TARGET_DIR="$BASE_DIR/\${APP_VERSION}-\${ARCHIVE_ID}"
MARKER="$TARGET_DIR/.ready"
BIN="$TARGET_DIR/drawium"

if [[ ! -f "$MARKER" || ! -x "$BIN" ]]; then
  echo "Extracting Drawium $APP_VERSION (first run only)..." >&2
  mkdir -p "$BASE_DIR"
  TMP_DIR="$(mktemp -d "$BASE_DIR/.extract.XXXXXX")"
  trap 'rm -rf "$TMP_DIR"' EXIT
  ARCHIVE_LINE="$(awk '/^__DRAWIUM_ARCHIVE_BELOW__$/{print NR + 1; exit 0;}' "$0")"
  tail -n +"$ARCHIVE_LINE" "$0" | "$CODEC" -dc | tar -xf - -C "$TMP_DIR" --strip-components=1
  touch "$TMP_DIR/.ready"
  rm -rf "$TARGET_DIR"
  mv "$TMP_DIR" "$TARGET_DIR"
  trap - EXIT
fi

exec "$BIN" "$@"
exit 1
__DRAWIUM_ARCHIVE_BELOW__
`;

  const outFd = openSync(sfxPath, "w", 0o755);
  const inFd = openSync(archivePath, "r");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    const stubBuf = Buffer.from(stub, "utf8");
    writeSync(outFd, stubBuf, 0, stubBuf.length);
    let bytesRead: number;
    while ((bytesRead = readSync(inFd, buf, 0, buf.length, null)) > 0) {
      let written = 0;
      while (written < bytesRead) {
        written += writeSync(outFd, buf, written, bytesRead - written);
      }
    }
  } finally {
    closeSync(inFd);
    closeSync(outFd);
  }
  chmodSync(sfxPath, 0o755);
  rmSync(archivePath, { force: true });
} else {
  console.log("[4/4] Writing SHA-256 checksum...");
}

const digest = sha256File(outputPath);
const filename = outputPath.slice(distDir.length + 1);
writeFileSync(checksumPath, `${digest}  ${filename}\n`, "utf8");

if (!keepStage) {
  rmSync(stageDir, { recursive: true, force: true });
}

const sizeBytes = statSync(outputPath).size;
const sizeMiB = (sizeBytes / (1024 * 1024)).toFixed(1);
console.log(`\nPackaged: dist/${filename} (${sizeMiB} MiB, ${sizeBytes.toLocaleString()} bytes)`);
console.log(`Checksum: dist/${filename}.sha256`);
console.log(`SHA-256:  ${digest}`);
