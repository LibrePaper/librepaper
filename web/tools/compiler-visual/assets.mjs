// The one place that knows where the fetched Visual files are.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const web = resolve(import.meta.dirname, "../..");

export function gluePath() {
  return join(web, "glue", "visual-glue.json");
}

export function readGlue() {
  const path = gluePath();
  if (!existsSync(path)) {
    throw Error(`Missing ${path}; run \`node tools/assets/pins.mjs fetch\` from the repository root`);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

export function modulePath(name) {
  return join(web, "wasm", `visual-${name}.wasm`);
}

export function moduleDigest(name) {
  const bytes = readFileSync(modulePath(name));
  return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
