import { convertToExcalidrawElements, newElementWith, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { McpRequest } from "../electron/mcp-schema";

type Diagram = Extract<McpRequest, { tool: "create_drawing" }>["elements"];
type Step = Extract<McpRequest, { tool: "add_elements" }>["elements"];
type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number];

function isShape(element: { type: string } | undefined): boolean {
  return element?.type === "rectangle" || element?.type === "ellipse" || element?.type === "diamond";
}

function convertDiagram(shapes: Step, existing?: readonly ExcalidrawElement[]) {
  const scene = new Map(existing?.map((element) => [element.id, element]));
  const added = new Map<string, Step[number]>();
  const targets = new Map<string, Skeleton>();
  for (const element of shapes) {
    if (scene.has(element.id) || added.has(element.id)) throw new Error(`Duplicate element ID: ${element.id}`);
    added.set(element.id, element);
  }

  function endpoint(id: string | undefined) {
    if (!id) return undefined;
    if (isShape(added.get(id))) return { id };
    const target = scene.get(id);
    if (target && !target.isDeleted &&
        (target.type === "rectangle" || target.type === "ellipse" || target.type === "diamond")) {
      // Give Excalidraw a copy of the target geometry for calculating the arrow binding.
      // The actual target stays in the scene with its text, styling, and existing bindings.
      const { type, x, y, width, height, angle, roundness } = target;
      targets.set(id, { id, type, x, y, width, height, angle, roundness });
      return { id };
    }
    if (existing) throw new Error(`Arrow target "${id}" must be an existing box, ellipse, or diamond.`);
  }

  const skeletons = shapes.map((element): Skeleton => {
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
  const converted = convertToExcalidrawElements([...targets.values(), ...skeletons], { regenerateIds: false });
  return { converted, targets };
}

export function serializeDiagram(diagram: Diagram): string {
  const shapes = new Map<string, Step[number]>();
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

  const { converted } = convertDiagram([...shapes.values()]);
  return serializeAsJSON(converted, { viewBackgroundColor: "#ffffff" }, {}, "local");
}

export function appendDiagram(existing: readonly ExcalidrawElement[], shapes: Step) {
  const { converted, targets } = convertDiagram(shapes, existing);
  const newBindings = new Map(converted.filter(({ id }) => targets.has(id))
    .map(({ id, boundElements }) => [id, boundElements]));
  const preserved = existing.map((element) => {
    const bindings = newBindings.get(element.id);
    return bindings?.length
      ? newElementWith(element, { boundElements: [...(element.boundElements ?? []), ...bindings] })
      : element;
  });
  const added = converted.filter(({ id }) => !targets.has(id)).map((element) => ({ ...element, index: null }));
  const ids = new Set(existing.map(({ id }) => id));
  for (const element of added) {
    if (ids.has(element.id)) throw new Error(`Duplicate generated element ID: ${element.id}`);
    ids.add(element.id);
  }
  return { elements: [...preserved, ...added], addedIds: added.map(({ id }) => id) };
}
