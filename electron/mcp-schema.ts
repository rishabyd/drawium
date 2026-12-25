import { isAbsolute } from "node:path";
import { z } from "zod/v4";

const id = z.string().min(1).max(128);
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const dimension = coordinate.min(0);
const fontSize = z.number().min(1).max(1000);
const color = z.string().regex(/^(transparent|#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8}))$/i);
const label = z.object({
  text: z.string().max(4000),
  fontSize: fontSize.optional(),
  fontFamily: z.union([z.literal(2), z.literal(3), z.literal(5)]).optional()
    .describe("2 for sans-serif, 3 for monospace, 5 for handwritten."),
});
const styling = {
  strokeColor: color.optional(),
  backgroundColor: color.optional(),
  strokeWidth: z.number().min(0).max(100).optional(),
  strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(),
  roughness: z.number().min(0).max(3).optional(),
  opacity: z.number().min(0).max(100).optional(),
};
const position = { id, x: coordinate, y: coordinate, ...styling };
const arrowhead = z.enum(["arrow", "bar", "dot", "triangle"]).nullable().optional();
const binding = z.object({ elementId: id }).nullable().optional();

const shape = z.union([
  z.object({
    ...position,
    type: z.enum(["rectangle", "ellipse", "diamond"]),
    width: dimension,
    height: dimension,
    label: label.optional(),
    roundness: z.object({ type: z.union([z.literal(1), z.literal(2), z.literal(3)]) }).nullable().optional(),
  }),
  z.object({ ...position, type: z.literal("text"), ...label.shape }),
  z.object({
    ...position,
    type: z.enum(["arrow", "line"]),
    points: z.array(z.tuple([coordinate, coordinate])).min(2).max(100),
    startArrowhead: arrowhead,
    endArrowhead: arrowhead,
    startBinding: binding,
    endBinding: binding,
    label: label.optional(),
  }),
]);

export const drawingStep = z.array(shape).min(1).max(16);
export const diagram = z.array(z.union([
  shape,
  z.object({ type: z.literal("cameraUpdate") }),
  z.object({ type: z.literal("delete"), ids: z.string().max(16_384) }),
])).min(1).max(1000);

export const drawingPath = z.string().refine(isAbsolute, "Use an absolute file path.");
export const drawingTitle = z.string().trim().min(1).max(120);
export const mcpRequest = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("list_tabs") }),
  z.object({ tool: z.literal("open_drawing"), path: drawingPath }),
  z.object({ tool: z.literal("get_scene"), tabId: id.optional() }),
  z.object({ tool: z.literal("start_drawing"), title: drawingTitle.optional() }),
  z.object({ tool: z.literal("add_elements"), tabId: id, elements: drawingStep, follow: z.boolean().optional() }),
  z.object({ tool: z.literal("create_drawing"), title: drawingTitle.optional(), elements: diagram }),
]);

export type McpRequest = z.infer<typeof mcpRequest>;
export type McpReply = { ok: true; text: string } | { ok: false; error: string };
