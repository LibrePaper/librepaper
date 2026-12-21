import { join } from "node:path";
import { readFileSync } from "node:fs";

// Shared browser-harness wiring for the real compiler probes.
export function compilerVisualHarness(root, names = ["markdown"]) {
  const compilerRoot = process.env.LP_COMPILER_VISUAL || join(root, "web/wasm/compiler-visual");
  const probes = new Map(names.map(name => [
    `/compiler-visual/${name}-probe.wasm`, readFileSync(join(compilerRoot, `${name}-probe.wasm`)),
  ]));
  return {
    define: { "import.meta.env.LP_COMPILER_VISUAL": JSON.stringify("/compiler-visual") },
    serve(request, response) {
      const probe = probes.get(request.url?.split("?")[0]);
      if (!probe) return false;
      response.setHeader("Content-Type", "application/wasm");
      response.end(probe);
      return true;
    },
  };
}
