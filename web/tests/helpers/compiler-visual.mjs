import { readFileSync } from "node:fs";
import { modulePath } from "../../tools/compiler-visual/assets.mjs";

// Shared browser-harness wiring for the fetched Visual compiler modules.
export function compilerVisualHarness(root, names = ["markdown"]) {
  const addresses = Object.fromEntries(names.map(name => ["visual-" + name, `/compiler-visual/visual-${name}.wasm`]));
  const files = new Map(names.map(name => [`/compiler-visual/visual-${name}.wasm`, modulePath(name)]));
  return {
    // The page reads module addresses from LIBREPAPER_MODULES.
    define: { "globalThis.LIBREPAPER_MODULES": JSON.stringify(addresses) },
    serve(request, response) {
      const file = files.get(request.url?.split("?")[0]);
      if (!file) return false;
      response.setHeader("Content-Type", "application/wasm");
      response.end(readFileSync(file));
      return true;
    },
  };
}
