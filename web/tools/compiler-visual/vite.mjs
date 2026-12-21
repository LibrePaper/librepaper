import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { oxideAssets } from "./oxide/assets.mjs";
import { prepare, probes } from "./prepare.mjs";

// Group worker assets under one digest so relative imports stay valid.
const compilerFiles = new Map();
export const compilerAssets = {
  name: "librepaper-compiler-assets",
  apply: "build",
  async config() {
    compilerFiles.clear();
    const stage = (name, files) => {
      const hash = createHash("sha256");
      for (const [path, bytes] of files) hash.update(path).update(bytes);
      const dir = "assets/" + name + "-" + hash.digest("hex").slice(0, 16);
      for (const [path, bytes] of files) compilerFiles.set(dir + path, bytes);
      return "/" + dir;
    };
    const { visual: root, oxide } = prepare(resolve(import.meta.dirname, "../.."));
    const visual = stage("compiler-visual", probes.map(file => ["/" + file, readFileSync(resolve(root, file))]));
    let worker = "";
    const q2Visual = process.env.LP_Q2_VISUAL === "1";
    if (process.env.LP_Q2 === "1" || q2Visual) {
      // Import outside Vite's config bundle to keep paths relative to the helper.
      const file = resolve(import.meta.dirname, "../q2/assets.mjs");
      const { q2Assets } = await import(pathToFileURL(file).href);
      const files = await q2Assets({ visual: q2Visual });
      for (const [path, bytes] of files) {
        if (!path.endsWith(".js")) continue;
        // Preserve the absolute keys in wasm-bindgen's import dictionary.
        const source = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
        files.set(path, source.replace(/(from ["'])\/pkg\//g, "$1./pkg/").replace(/(from ["'])\/src\//g, "$1../src/"));
      }
      worker = stage("q2", files) + "/q2-preview-worker.js";
    }
    return { define: {
      "import.meta.env.LP_COMPILER_VISUAL": JSON.stringify(visual),
      "import.meta.env.LP_Q2_VISUAL": JSON.stringify(q2Visual),
      "import.meta.env.LP_Q2_WORKER": JSON.stringify(worker),
      "import.meta.env.LP_OXIDE": JSON.stringify(oxideAssets(oxide, stage)),
    } };
  },
  buildStart() {
    for (const [fileName, source] of compilerFiles) this.emitFile({ type: "asset", fileName, source });
  },
};
