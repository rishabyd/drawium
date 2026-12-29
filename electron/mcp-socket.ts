import { lstat, mkdir, unlink } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { mcpRequest } from "./mcp-schema";
import type { McpReply, McpRequest } from "./mcp-schema";

const maxBytes = 32 * 1024 * 1024;
const connectionHelp = "Could not connect to Drawium. Enable MCP access in Drawium Settings or run drawium --enable-mcp in your Wayland session.";

function socketPath(): string {
  if (!process.env.XDG_RUNTIME_DIR) {
    throw new Error("XDG_RUNTIME_DIR is required. Start the MCP client from your Linux desktop session.");
  }
  return join(process.env.XDG_RUNTIME_DIR, "drawium-mcp", "workspace.sock");
}

async function readBody(stream: AsyncIterable<Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("The workspace message exceeds 32 MiB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function callWorkspace(payload: McpRequest, ping = false): Promise<McpReply> {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath: socketPath(),
      path: ping ? "/ping" : "/workspace",
      method: "POST",
      agent: false,
      timeout: 20_000,
    }, (response) => {
      void readBody(response).then((body) => resolve(JSON.parse(body))).catch(reject);
    });
    req.on("timeout", () => req.destroy(new Error("Drawium did not respond in time.")));
    req.on("error", (error: NodeJS.ErrnoException) => {
      reject(!ping && (error.code === "ENOENT" || error.code === "ECONNREFUSED")
        ? new Error(connectionHelp) : error);
    });
    req.end(ping ? undefined : JSON.stringify(payload));
  });
}

export async function listenForMcp(dispatch: (request: McpRequest) => Promise<McpReply>): Promise<Server> {
  const path = socketPath();
  const dir = dirname(path);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new Error("Drawium MCP requires a private runtime directory.");
  }
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing) {
    if (!existing.isSocket()) throw new Error("The Drawium MCP socket path is already in use.");
    const active = await callWorkspace({ tool: "list_tabs" }, true).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ECONNREFUSED") throw error;
      return null;
    });
    if (active) throw new Error("A Drawium MCP listener is already running.");
    await unlink(path);
  }

  const server = createServer(async (req, res) => {
    let reply: McpReply;
    try {
      if (req.method === "POST" && req.url === "/workspace") {
        reply = await dispatch(mcpRequest.parse(JSON.parse(await readBody(req))));
      } else if (req.method === "POST" && req.url === "/ping") {
        reply = { ok: true, text: "Drawium" };
      } else {
        res.statusCode = 404;
        reply = { ok: false, error: "Unknown endpoint." };
      }
    } catch (error) {
      reply = { ok: false, error: String(error) };
    }
    const body = JSON.stringify(reply);
    res.end(Buffer.byteLength(body) <= maxBytes
      ? body : JSON.stringify({ ok: false, error: "The drawing is too large to return over MCP." }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}
