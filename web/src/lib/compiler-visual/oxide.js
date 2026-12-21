import * as latex from "../latex.js";
import { createHtmlCompiler } from "../latex/html.js";
import { latexNodes } from "./latex-nodes.js";

export function createOxide() {
  const compiler = createHtmlCompiler({ oxide: import.meta.env?.LP_OXIDE });
  return {
    cancel: compiler.cancel,
    configuration() {
      const base = latex.at();
      return base ? compiler.configuration(base, latex.settings()) : null;
    },
    async compile(tree, configuration) {
      const { base, settings } = configuration;
      const { provenance, ...page } = await compiler.compile(tree, { base, settings, configuration, warm: true });
      // A partial document can still explain a compiler error in Preview.
      // Neither that HTML nor malformed metadata can authorize an edit.
      if (!page.ok || ![0, 1].includes(page.status) ||
          page.diagnostics.some(item => item.severity === "error")) {
        return { ...page, ok: false };
      }
      if (provenance) {
        try {
          const files = Object.keys(tree.texts);
          const nodes = latexNodes(JSON.parse(provenance), files, tree.texts, "/work");
          return { ...page, map: { version: 1, files, nodes } };
        } catch {
          // The page is still usable as a read-only preview.
        }
      }
      return page;
    },
  };
}
