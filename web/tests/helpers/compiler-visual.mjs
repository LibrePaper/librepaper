import { readFileSync } from "node:fs";
import { modulePath, moduleAddress } from "../../tools/compiler-visual/assets.mjs";

// Shared browser-harness wiring for the fetched compiler modules.
export function compilerVisualHarness(root, names = ["markdown"]) {
  const addresses = Object.fromEntries(names.map(name => [name, moduleAddress(name)]));
  const files = new Map(names.map(name => [moduleAddress(name), modulePath(name)]));
  return {
    // A line for the page's entry. Addresses the page already holds win.
    setup: `globalThis.LIBREPAPER_MODULES = { ...${JSON.stringify(addresses)}, ...globalThis.LIBREPAPER_MODULES };`,
    serve(request, response) {
      const file = files.get(request.url?.split("?")[0]);
      if (!file) return false;
      response.setHeader("Content-Type", "application/wasm");
      response.end(readFileSync(file));
      return true;
    },
  };
}
