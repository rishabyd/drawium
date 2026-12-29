import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod/v4";
import { version } from "../package.json";
import { diagram, drawingPath, drawingStep, drawingTitle } from "./mcp-schema";
import type { McpRequest } from "./mcp-schema";
import { callWorkspace } from "./mcp-socket";

async function runMcpServer(): Promise<void> {
  const server = new McpServer({ name: "drawium", version }, {
    instructions: "Enable MCP access in Drawium Settings or run `drawium --enable-mcp` for this session. For live drawing, call start_drawing before " +
      "sending any shapes. Then call add_elements separately for each small section as you work. " +
      "Wait for each reply before adding the next section, including connections to earlier shapes. " +
      "Use create_drawing to import an already complete diagram and get_scene to check the live canvas.",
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

  server.registerTool("start_drawing", {
    description: "Open a new, empty, editable Drawium tab and return its tabId. Use this first when " +
      "the user wants to see a diagram take shape as you work. Follow with separate add_elements calls.",
    inputSchema: { title: drawingTitle.optional() },
    annotations: { destructiveHint: false },
  }, ({ title }) => call(() => ({ tool: "start_drawing", title })));

  server.registerTool("add_elements", {
    description: "Add one small step to an open Drawium tab. Send a few elements per call and wait for the " +
      "reply so the user can watch each step appear. Use distinct IDs, x/y coordinates, and width/height for shapes. " +
      "Use label: {text, fontSize?, fontFamily?} for centered shape labels, and type text for standalone text. " +
      "Arrows use relative points like [[0,0],[180,0]] and startBinding/endBinding: {elementId}. " +
      "An arrow can bind to a box added in an earlier call. Use fontFamily 3 for monospace. " +
      "Each call becomes one undo step. Use follow=false to leave the view as-is.",
    inputSchema: {
      tabId: z.string().min(1).max(128),
      elements: drawingStep,
      follow: z.boolean().optional().describe("Fit the active canvas after this step. Defaults to true."),
    },
    annotations: { destructiveHint: false },
  }, ({ tabId, elements, follow }) => call(() => ({ tool: "add_elements", tabId, elements, follow })));

  server.registerTool("create_drawing", {
    description: "Open an already complete diagram as an editable unsaved drawing in a new Drawium tab. " +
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
