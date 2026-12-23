// The one place that knows where the fetched Visual files are.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const web = resolve(import.meta.dirname, "../..");

// The LaTeXML glue: its files and licences, as one JSON document.
export function readGlue() {
  const path = join(web, "glue", "latexml-glue.json");
  if (!existsSync(path)) {
    throw Error(`Missing ${path}; run \`node tools/assets/pins.mjs fetch\` from the repository root`);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

// The Quarto wasm-bindgen JavaScript.
export function readQuartoGlue() {
  return readFileSync(join(web, "glue", "quarto.js"), "utf8");
}

export function modulePath(name) {
  return join(web, "wasm", `${name}.wasm`);
}

export function moduleDigest(name) {
  const bytes = readFileSync(modulePath(name));
  return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

// Where a harness serves a module: the mirror's shape, with the digest in the path.
export function moduleAddress(name) {
  return `/wasm/${moduleDigest(name).sha256}/${name}.wasm`;
}
