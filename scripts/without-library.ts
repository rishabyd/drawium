import { readFileSync } from "node:fs";
import type { BunPlugin } from "bun";

// Excalidraw 0.18.1 has no library feature switch. Remove the built-in
// entry points before bundling, keeping the shared sidebar's search tab.
// Fail the build if an upstream change invalidates any of these boundaries.
function withoutLibrary(source: string): string {
  function remove(start: string, end = start, replacement = "") {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || from !== source.lastIndexOf(start) || to < from || to - from > 2000) {
      throw new Error(`Review Excalidraw library removal near ${start}`);
    }
    source = source.slice(0, from) + replacement + source.slice(to + end.length);
  }

  // Toolbar, command palette, sidebar tab and its contents.
  remove('Z(ud.Trigger,{__fallback:!0,icon:jn,title:mr(g("toolBar.library"))', 'children:g("toolBar.library")}),');
  remove('{label:g("toolBar.library"),', 'tab:pt.defaultTab}})}},');
  remove("vo(no.TabTrigger,{tab:ia,children:jn}),");
  remove("vo(no.Tab,{tab:ia,children:vo(fw,{})}),");

  // Context menu item and action registration.
  remove(",jp,$e,up,", undefined, ",up,");
  remove('var jp=D({name:"addToLibrary",', 'label:"labels.addToLibrary"});');

  // Ignore library drag payloads and library files, including renamed JSON.
  remove("let l=t.dataTransfer.getData(je.excalidrawlib);", "return}if(r&&await this.loadFileToCanvas", "if(r&&await this.loadFileToCanvas");
  remove("i.type===je.excalidrawlib&&await this.library.updateLibrary(", 'g("errors.importLibraryError")})})', "void 0");
  return source;
}

let applied = false;

export function verifyLibraryRemoval(): void {
  if (!applied) {
    throw new Error("Excalidraw entry point changed. Review library removal before packaging.");
  }
}

export const withoutLibraryPlugin: BunPlugin = {
  name: "drawium-without-library",
  setup(build) {
    build.onLoad({ filter: /@excalidraw\/excalidraw\/dist\/prod\/index\.js$/ }, ({ path }) => {
      const contents = withoutLibrary(readFileSync(path, "utf8"));
      applied = true;
      return { contents, loader: "js" };
    });
  },
};
