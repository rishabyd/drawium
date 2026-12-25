import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod/v4";
import { version } from "../package.json";
import { diagram, drawingPath, drawingTitle } from "./mcp-schema";
import type { McpRequest } from "./mcp-schema";
import { callWorkspace } from "./mcp-socket";

async function runMcpServer(): Promise<void> {
  const server = new McpServer({ name: "drawium", version }, {
    instructions: "Open Drawium with `drawium --enable-mcp` to use the workspace tools. " +
      "Create diagrams in new unsaved tabs with create_drawing. Use get_scene for live .excalidraw JSON.",
  });

  async function call(request: () => McpRequest) {
    try {
      const reply = await callWorkspace(request());
      return reply.ok
        ? { content: [{ type: "text" as const, text: reply.text }] }
        : { isError: true, content: [{ type: "text" as const, text: reply.error }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text" as const, text: String(error) }] };
    }
  }

  server.registerTool("list_tabs", {
    description: "List open Drawium tabs, their IDs, and the active tab.",
    annotations: { readOnlyHint: true },
  }, () => call(() => ({ tool: "list_tabs" })));

  server.registerTool("open_drawing", {
    description: "Open a local .excalidraw file or focus its existing tab. Returns the tab ID.",
    inputSchema: { path: drawingPath },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, ({ path }) => call(() => ({ tool: "open_drawing", path })));

  server.registerTool("get_scene", {
    description: "Read the complete .excalidraw JSON for a tab, including unsaved edits. Defaults to the active tab.",
    inputSchema: { tabId: z.string().optional() },
    annotations: { readOnlyHint: true },
  }, ({ tabId }) => call(() => ({ tool: "get_scene", tabId })));

  server.registerTool("create_drawing", {
    description: "Create an editable unsaved drawing in a new Drawium tab. " +
      "Uses the basic Excalidraw MCP element format. Give every shape a unique ID and x/y coordinates. " +
      "Use width/height for rectangle, ellipse, and diamond, and label: {text, fontSize?} for centered labels. " +
      "Use text for standalone text, and relative points such as [[0,0],[180,0]] for arrows and lines. " +
      "Connect arrows with startBinding/endBinding: {elementId}. Camera updates are ignored. " +
      "Place the shapes in drawing order.",
    inputSchema: {
      title: drawingTitle.optional(),
      elements: z.union([
        z.string().max(1_000_000).describe("JSON array string, as accepted by Excalidraw MCP create_view."),
        diagram,
      ]),
    },
    annotations: { destructiveHint: false },
  }, ({ title, elements }) => call(() => ({
    tool: "create_drawing",
    title,
    elements: typeof elements === "string" ? diagram.parse(JSON.parse(elements)) : elements,
  })));

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stdin.once("end", () => void server.close());
}

void runMcpServer().catch((error) => {
  console.error("[drawium:mcp]", error);
  process.exitCode = 1;
});
