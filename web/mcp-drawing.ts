import { convertToExcalidrawElements, serializeAsJSON } from "@excalidraw/excalidraw";
import type { McpRequest } from "../electron/mcp-schema";

type Diagram = Extract<McpRequest, { tool: "create_drawing" }>["elements"];
type Shape = Exclude<Diagram[number], { type: "cameraUpdate" | "delete" }>;
type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number];

export function serializeDiagram(diagram: Diagram): string {
  const shapes = new Map<string, Shape>();
  for (const element of diagram) {
    if (element.type === "cameraUpdate") continue;
    if (element.type === "delete") {
      for (const id of element.ids.split(",")) shapes.delete(id.trim());
      continue;
    }
    if (shapes.has(element.id)) throw new Error(`Duplicate element ID: ${element.id}`);
    shapes.set(element.id, element);
  }
  if (!shapes.size) throw new Error("Add at least one visible element.");

  function endpoint(id: string | undefined) {
    if (!id) return undefined;
    const shape = shapes.get(id);
    if (shape?.type === "rectangle" || shape?.type === "ellipse" || shape?.type === "diamond") {
      return { id };
    }
  }

  const skeletons = Array.from(shapes.values(), (element): Skeleton => {
    if ("points" in element) {
      const { startBinding, endBinding, points, ...line } = element;
      return {
        ...line,
        points: points as Extract<Skeleton, { type: "line" }>["points"],
        endArrowhead: line.endArrowhead === undefined && line.type === "arrow" ? "arrow" : line.endArrowhead,
        start: endpoint(startBinding?.elementId),
        end: endpoint(endBinding?.elementId),
      };
    }
    return element;
  });
  const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false });
  return serializeAsJSON(elements, { viewBackgroundColor: "#ffffff" }, {}, "local");
}
