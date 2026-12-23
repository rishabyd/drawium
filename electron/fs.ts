import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";

export interface XdgPaths {
  configDir: string;
  stateDir: string;
  dataDir: string;
  recoveryFile: string;
  recentFile: string;
  libraryFile: string;
}

export interface DocumentPayload {
  path: string;
  name: string;
  content: string;
  hash: string;
  size: number;
}

export interface RecoveryPayload {
  content: string;
  sourcePath: string | null;
  savedAt: number;
}

export interface SaveMeta {
  path: string;
  name: string;
  hash: string;
  size: number;
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export function xdgPaths(env: Record<string, string | undefined> = process.env): XdgPaths {
  const home = env.HOME || homedir();
  const configDir = join(env.XDG_CONFIG_HOME || join(home, ".config"), "drawium");
  const stateDir = join(env.XDG_STATE_HOME || join(home, ".local", "state"), "drawium");
  const dataDir = join(env.XDG_DATA_HOME || join(home, ".local", "share"), "drawium");
  return {
    configDir,
    stateDir,
    dataDir,
    recoveryFile: join(stateDir, "recovery.json"),
    recentFile: join(configDir, "recent.json"),
    libraryFile: join(dataDir, "library.json"),
  };
}

export function hashBytes(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function isExcalidrawPath(filePath: string): boolean {
  return extname(filePath).toLowerCase() === ".excalidraw";
}

export function normalizeSavePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("Empty file path");
  }
  const abs = resolve(trimmed);
  const ext = extname(abs);
  if (!ext) {
    return `${abs}.excalidraw`;
  }
  if (ext.toLowerCase() !== ".excalidraw") {
    throw new Error("Drawings must use the .excalidraw extension");
  }
  return abs;
}

export function validateExcalidrawJson(content: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as Record<string, unknown>).type !== "excalidraw"
  ) {
    throw new Error('Expected an Excalidraw drawing document (type: "excalidraw")');
  }
  const version = (parsed as Record<string, unknown>).version;
  if (typeof version !== "number" || version < 1 || version > 2) {
    throw new Error(`Unsupported Excalidraw document version: ${String(version)}`);
  }
  if (!Array.isArray((parsed as Record<string, unknown>).elements)) {
    throw new Error("Excalidraw document is missing its elements array");
  }
}

export function atomicWrite(targetPath: string, data: string | Uint8Array): { size: number; hash: string } {
  const abs = resolve(targetPath);
  const dir = dirname(abs);
  mkdirSync(dir, { recursive: true });
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const tmpName = `.${basename(abs)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  const tmpPath = join(dir, tmpName);
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "w", 0o644);
    let offset = 0;
    while (offset < bytes.byteLength) {
      offset += writeSync(fd, bytes, offset, bytes.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, abs);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
    } catch {
      // ignore
    }
    throw err;
  }
  return { size: bytes.byteLength, hash: hashBytes(bytes) };
}

export async function atomicWriteAsync(
  targetPath: string,
  data: string | Uint8Array,
): Promise<{ size: number; hash: string }> {
  const abs = resolve(targetPath);
  const dir = dirname(abs);
  await mkdir(dir, { recursive: true });
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const tmpName = `.${basename(abs)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  const tmpPath = join(dir, tmpName);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(tmpPath, "w", 0o644);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset);
      offset += bytesWritten;
    }
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tmpPath, abs);
  } catch (err) {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
    try {
      await unlink(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
  return { size: bytes.byteLength, hash: hashBytes(bytes) };
}

export function readDocument(rawPath: string): DocumentPayload {
  const abs = resolve(rawPath);
  if (!isExcalidrawPath(abs)) {
    throw new Error("Choose a .excalidraw drawing");
  }
  const bytes = readFileSync(abs);
  const content = bytes.toString("utf8");
  validateExcalidrawJson(content);
  return {
    path: abs,
    name: basename(abs),
    content,
    hash: hashBytes(bytes),
    size: bytes.byteLength,
  };
}

export async function readDocumentAsync(rawPath: string): Promise<DocumentPayload> {
  const abs = resolve(rawPath);
  if (!isExcalidrawPath(abs)) {
    throw new Error("Choose a .excalidraw drawing");
  }
  const bytes = await readFile(abs);
  const content = bytes.toString("utf8");
  validateExcalidrawJson(content);
  return {
    path: abs,
    name: basename(abs),
    content,
    hash: hashBytes(bytes),
    size: bytes.byteLength,
  };
}

export function saveDocument(
  rawPath: string,
  content: string,
  expectedHash?: string | null,
  forceOverwrite = false,
): SaveMeta {
  const abs = normalizeSavePath(rawPath);
  validateExcalidrawJson(content);
  if (expectedHash && !forceOverwrite && existsSync(abs)) {
    const diskBytes = readFileSync(abs);
    const diskHash = hashBytes(diskBytes);
    if (diskHash !== expectedHash) {
      throw new ConflictError(
        "This drawing changed on disk. Use Save As to keep your edits in another file.",
      );
    }
  }
  const normalized = content.endsWith("\n") ? content : `${content}\n`;
  const { size, hash } = atomicWrite(abs, normalized);
  return {
    path: abs,
    name: basename(abs),
    hash,
    size,
  };
}

export async function saveDocumentAsync(
  rawPath: string,
  content: string,
  expectedHash?: string | null,
  forceOverwrite = false,
): Promise<SaveMeta> {
  const abs = normalizeSavePath(rawPath);
  validateExcalidrawJson(content);
  if (expectedHash && !forceOverwrite) {
    try {
      const diskBytes = await readFile(abs);
      if (hashBytes(diskBytes) !== expectedHash) {
        throw new ConflictError(
          "This drawing changed on disk. Use Save As to keep your edits in another file.",
        );
      }
    } catch (err) {
      if (err instanceof ConflictError) {
        throw err;
      }
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }
  const normalized = content.endsWith("\n") ? content : `${content}\n`;
  const { size, hash } = await atomicWriteAsync(abs, normalized);
  return {
    path: abs,
    name: basename(abs),
    hash,
    size,
  };
}

export function loadRecentFiles(paths: XdgPaths): string[] {
  try {
    if (!existsSync(paths.recentFile)) {
      return [];
    }
    const parsed = JSON.parse(readFileSync(paths.recentFile, "utf8"));
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((entry): entry is string => typeof entry === "string" && isExcalidrawPath(entry))
      .slice(0, 12);
  } catch {
    return [];
  }
}

export function pushRecentFile(paths: XdgPaths, filePath: string): string[] {
  const abs = resolve(filePath);
  const current = loadRecentFiles(paths).filter((entry) => entry !== abs);
  const next = [abs, ...current].slice(0, 12);
  try {
    atomicWrite(paths.recentFile, `${JSON.stringify(next, null, 2)}\n`);
  } catch {
    // Non-fatal metadata update.
  }
  return next;
}

export function saveRecovery(
  paths: XdgPaths,
  content: string,
  sourcePath: string | null,
  skipValidate = false,
): void {
  if (!skipValidate) {
    validateExcalidrawJson(content);
  }
  const payload: RecoveryPayload = {
    content,
    sourcePath,
    savedAt: Date.now(),
  };
  atomicWrite(paths.recoveryFile, JSON.stringify(payload));
}

export async function saveRecoveryAsync(
  paths: XdgPaths,
  content: string,
  sourcePath: string | null,
): Promise<void> {
  // Recovery payloads come directly from Excalidraw's own serializeAsJSON; skip
  // synchronous full JSON.parse re-validation to avoid stalling on large images.
  const payload: RecoveryPayload = {
    content,
    sourcePath,
    savedAt: Date.now(),
  };
  await atomicWriteAsync(paths.recoveryFile, JSON.stringify(payload));
}

export function loadRecovery(paths: XdgPaths): RecoveryPayload | null {
  try {
    if (!existsSync(paths.recoveryFile)) {
      return null;
    }
    const parsed = JSON.parse(readFileSync(paths.recoveryFile, "utf8")) as Partial<RecoveryPayload>;
    if (typeof parsed.content !== "string" || typeof parsed.savedAt !== "number") {
      return null;
    }
    validateExcalidrawJson(parsed.content);
    return {
      content: parsed.content,
      sourcePath: typeof parsed.sourcePath === "string" ? parsed.sourcePath : null,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function clearRecovery(paths: XdgPaths): void {
  try {
    if (existsSync(paths.recoveryFile)) {
      unlinkSync(paths.recoveryFile);
    }
  } catch {
    // ignore
  }
}

export function loadLibrary(paths: XdgPaths): string | null {
  try {
    if (!existsSync(paths.libraryFile)) {
      return null;
    }
    return readFileSync(paths.libraryFile, "utf8");
  } catch {
    return null;
  }
}

export function saveLibrary(paths: XdgPaths, content: string): void {
  JSON.parse(content);
  atomicWrite(paths.libraryFile, content);
}

export async function saveLibraryAsync(paths: XdgPaths, content: string): Promise<void> {
  await atomicWriteAsync(paths.libraryFile, content);
}
