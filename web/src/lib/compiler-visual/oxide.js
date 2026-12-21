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
    async compile(tree, configuration, options = {}) {
      const { base, settings } = configuration;
      const { provenance, ...page } = await compiler.compile(tree, { base, settings, configuration, warm: true, signal: options.signal, protected: options.protected });
      // A partial document can still explain a compiler error in Preview.
      // Neither that HTML nor malformed metadata can authorize an edit.
      // Oxide uses status 2 for a recoverable document with usable HTML and
      // diagnostics (for example an unfinished environment). Keep that page
      // available to Preview/Visual; only hard errors or error diagnostics
      // invalidate its provenance.
      if (!page.ok || ![0, 1, 2].includes(page.status) ||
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
