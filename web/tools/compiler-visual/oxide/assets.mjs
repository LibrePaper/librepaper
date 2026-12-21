import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const worker = "latexml-worker.js";
// The worker's importScripts, Emscripten binary and CSS_RESOURCES.
// loadCss fetches LaTeXML.css under the lowercase distribution name.
export const oxideFiles = [
  worker, "kpse-resolve.js", "bundle-mode.js", "latexml.js", "latexml.wasm",
  "LaTeXML-blue.css", "LaTeXML-marginpar.css", "LaTeXML-navbar-left.css",
  "LaTeXML-navbar-right.css", "latexml.css", "ltx-amsart.css", "ltx-apj.css",
  "ltx-article.css", "ltx-book.css", "ltx-listings.css", "ltx-report.css",
  "ltx-svjour.css", "ltx-ulem.css",
];

export function oxideAssets(directory, stage) {
  if (!directory) throw Error("Missing Oxide compiler directory");
  if (!isAbsolute(directory)) throw Error("LP_OXIDE_WASM must be an absolute directory");
  const assets = new Map(oxideFiles.map(name => ["/" + name, readFileSync(join(directory, name))]));
  const wasm = new WebAssembly.Module(assets.get("/latexml.wasm"));
  const exports = WebAssembly.Module.exports(wasm);
  const glue = assets.get("/latexml.js").toString();
  const controller = assets.get("/" + worker).toString();
  for (const name of ["provenance_ptr", "provenance_len"]) {
    if (!exports.some(e => e.name === name && e.kind === "function") || !glue.includes("_" + name)) {
      throw Error(`LP_OXIDE_WASM needs patched WASM and glue with ${name}`);
    }
  }
  if (!controller.includes('const provenanceLength = ok && typeof moduleInstance._provenance_ptr === "function"') ||
      !controller.includes('typeof moduleInstance._provenance_len === "function" ? moduleInstance._provenance_len() : 0') ||
      !controller.includes("provenanceLength > 0 &&") ||
      !controller.includes("provenance: readText(moduleInstance._provenance_ptr(), provenanceLength)")) {
    throw Error("LP_OXIDE_WASM needs the worker with guarded provenance replies");
  }
  const root = stage("oxide", assets, ["README.md", "wasm-latex-MIT.txt", "oxide/LICENSE", "oxide/THIRD-PARTY-NOTICES", "oxide/LGPL-2.1.txt", "oxide/LGPL-3.0.txt", "oxide/GPL-3.0.txt"]);
  const files = {};
  for (const [path, bytes] of assets) {
    files[path.slice(1)] = {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      url: root + path,
    };
  }
  return { root, worker, files };
}
