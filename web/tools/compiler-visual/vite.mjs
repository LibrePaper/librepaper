import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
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
    const stage = (name, files, licenseFiles = []) => {
      const notice = readFileSync(resolve(import.meta.dirname, `${name === "oxide" ? "oxide-" : name === "q2" ? "q2-" : ""}THIRD_PARTY_NOTICES.md`), "utf8");
      const staged = [...files, ["/THIRD_PARTY_NOTICES.md", Buffer.from(notice)], ...licenseFiles.map(file => ["/LICENSES/" + file, readFileSync(resolve(import.meta.dirname, "LICENSES", file))])];
      const hash = createHash("sha256");
      for (const [path, bytes] of staged) hash.update(path).update(bytes);
      const dir = "assets/" + name + "-" + hash.digest("hex").slice(0, 16);
      for (const [path, bytes] of staged) compilerFiles.set(dir + path, bytes);
      return "/" + dir;
    };
    const { visual: visualRoot, oxide } = prepare(resolve(import.meta.dirname, "../.."));
    const visual = stage("compiler-visual", probes.map(file => ["/" + file, readFileSync(resolve(visualRoot, file))]), ["README.md", "wasm-markdown-MIT.txt", "wasm-typst-MIT.txt", "wasm-bibliography-MIT.txt", "wasm-orgmode-MIT.txt", "typst/NOTICE", "typst/NOTICE.upstream"]);
    // Import outside Vite's config bundle to keep paths relative to the helper.
    const file = resolve(import.meta.dirname, "../q2/assets.mjs");
    const { q2Assets, q2PackageNeedsBuild, q2Root } = await import(pathToFileURL(file).href);
    const q2root = q2Root();
    if (!process.env.Q2_ROOT && q2PackageNeedsBuild(q2root)) {
      execFileSync("bash", [resolve(import.meta.dirname, "../q2/build.sh")], {
        cwd: resolve(import.meta.dirname, "../.."),
        stdio: "inherit",
        env: { ...process.env, Q2_OUTPUT_ROOT: q2root },
      });
    }
    const files = await q2Assets({ visual: true });
    for (const [path, bytes] of files) {
      if (!path.endsWith(".js")) continue;
      // Preserve the absolute keys in wasm-bindgen's import dictionary.
      const source = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
      files.set(path, source.replace(/(from ["'])\/pkg\//g, "$1./pkg/").replace(/(from ["'])\/src\//g, "$1../src/"));
    }
    const worker = stage("q2", files, ["README.md", "q2/LICENSE", "q2/CARGO-LOCK-SHA256.txt", "q2/MPL-2.0.txt", "q2/Viz.js.txt", "q2/Font-Awesome.txt", "q2/Mermaid.txt", "q2/Reveal.js.txt"]) + "/q2-preview-worker.js";
    return { define: {
      "import.meta.env.LP_COMPILER_VISUAL": JSON.stringify(visual),
      "import.meta.env.LP_Q2_VISUAL": JSON.stringify(true),
      "import.meta.env.LP_Q2_WORKER": JSON.stringify(worker),
      "import.meta.env.LP_OXIDE": JSON.stringify(oxideAssets(oxide, stage)),
    } };
  },
  buildStart() {
    for (const [fileName, source] of compilerFiles) this.emitFile({ type: "asset", fileName, source });
  },
};
