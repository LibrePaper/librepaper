import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

// Stage each glue group under one digest so relative imports stay valid.
const staged = new Map();
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export const compilerAssets = {
  name: "librepaper-compiler-assets",
  apply: "build",
  async config() {
    staged.clear();
    // Import outside Vite's config bundle to keep paths relative to the helpers.
    const helper = name => pathToFileURL(resolve(import.meta.dirname, name)).href;
    const { readGlue, moduleDigest } = await import(helper("assets.mjs"));
    const { q2ScriptAssets } = await import(helper("../q2/assets.mjs"));
    const glue = readGlue();

    // The digest covers the group's files, licences and module bytes.
    const stage = (name, { files = {}, licenses = {} }, moduleSha = "") => {
      const entries = [...Object.entries(files), ...Object.entries(licenses)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const hash = createHash("sha256");
      for (const [path, text] of entries) hash.update(path).update("\0").update(text).update("\0");
      hash.update(moduleSha);
      const dir = "assets/visual-" + name + "-" + hash.digest("hex").slice(0, 16);
      for (const [path, text] of entries) staged.set(dir + "/" + path, Buffer.from(text));
      return "/" + dir;
    };

    stage("modules", { licenses: glue.modules.licenses });

    // The Quarto worker and its bridge get their absolute imports rewritten.
    const quartoFiles = {};
    for (const [path, bytes] of await q2ScriptAssets()) {
      let text = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
      if (path.endsWith(".js")) {
        text = text.replace(/(from ["'])\/pkg\//g, "$1./pkg/").replace(/(from ["'])\/src\//g, "$1../src/");
      }
      quartoFiles[path.slice(1)] = text;
    }
    const quarto = stage("quarto", { files: quartoFiles, licenses: glue.quarto.licenses }, moduleDigest("quarto").sha256);

    const latexModule = moduleDigest("latex");
    const latex = stage("latex", glue.latex, latexModule.sha256);
    // The browser checks each size and digest before use.
    const files = {};
    for (const [name, text] of Object.entries(glue.latex.files)) {
      const bytes = Buffer.from(text);
      files[name] = { size: bytes.length, sha256: sha256(bytes), url: latex + "/" + name };
    }
    // Its address comes from the page: visualModule("latex") in lib/visual-module.js.
    files["latexml.wasm"] = { ...latexModule, module: "latex" };
    const oxide = { root: latex, worker: "latexml-worker.js", files };

    return { define: {
      "import.meta.env.LP_Q2_WORKER": JSON.stringify(quarto + "/q2-preview-worker.js"),
      "import.meta.env.LP_OXIDE": JSON.stringify(oxide),
    } };
  },
  buildStart() {
    for (const [fileName, source] of staged) this.emitFile({ type: "asset", fileName, source });
  },
};
