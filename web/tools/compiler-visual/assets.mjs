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

// A release's full source archive leaves the modules out and ships their digests instead.
export function moduleDigest(name) {
  const path = modulePath(name);
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  }
  const digestsPath = join(web, "wasm", "digests.json");
  if (existsSync(digestsPath)) {
    const entry = JSON.parse(readFileSync(digestsPath, "utf8"))[name];
    if (entry) return entry;
  }
  throw Error(`Missing ${path} and no digest for ${name} in ${digestsPath}; run \`node tools/assets/pins.mjs fetch\` from the repository root`);
}

// Where a harness serves a module: the mirror's shape, with the digest in the path.
export function moduleAddress(name) {
  return `/wasm/${moduleDigest(name).sha256}/${name}.wasm`;
}
