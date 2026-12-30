import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The CodeMirror binding fork. Its rows are source files pinned by full commit,
// not releases: see docs/dev/loro-codemirror.md.
export const LORO_REPO = "vincentarelbundock/loro-codemirror";

// Every pinned file: its name, the release repository it comes from, and the
// prefix it lives under, both in web/ locally and on the asset mirror.
// `glue` is a build input the web build reads from web/glue/. `vendor` is the
// fork's source, read from web/vendor/. Both are fetched and checked like the
// rest but never go to the asset mirror: see isMirrored. `source` is the path
// of a vendor file in the fork.
export const PINNED_FILES = new Map([
  ["markdown.wasm", { repo: "wasm-markdown", prefix: "wasm" }],
  ["org.wasm", { repo: "wasm-orgmode", prefix: "wasm" }],
  ["bibliography.wasm", { repo: "wasm-bibliography", prefix: "wasm" }],
  ["citations.wasm", { repo: "wasm-bibliography", prefix: "wasm" }],
  ["typst.wasm", { repo: "wasm-typst", prefix: "wasm" }],
  ["typst-syntax.wasm", { repo: "wasm-typst", prefix: "wasm" }],
  ["weavon.wasm", { repo: "wasm-upstream", prefix: "wasm" }],
  ["weavon.js", { repo: "wasm-upstream", prefix: "glue" }],
  ["harper.wasm", { repo: "wasm-upstream", prefix: "wasm" }],
  ["page.wasm", { repo: "wasm-upstream", prefix: "wasm" }],
  ["texyon.wasm", { repo: "wasm-upstream", prefix: "wasm" }],
  ["texyon-pack.tar.gz", { repo: "wasm-upstream", prefix: "wasm" }],
  ["quarto.wasm", { repo: "wasm-upstream", prefix: "wasm" }],
  ["quarto.js", { repo: "wasm-upstream", prefix: "glue" }],
  ...["jetbrains-mono", "jetbrains-mono-italic", "jetbrains-mono-semibold", "fira-code", "source-code-pro",
    "source-code-pro-italic", "ibm-plex-mono", "ibm-plex-mono-italic", "ibm-plex-mono-semibold", "cascadia-code",
    "cascadia-code-italic", "opendyslexic", "opendyslexic-italic", "opendyslexic-bold"].map((name) => [`${name}.woff2`, { repo: "editor-fonts", prefix: "fonts" }]),
  // wasm-latex also releases the LaTeXML files for HTML preview and Visual, on its own tag. The `latex` row is
  // the big LaTeX release and is not in this map: see parseAssetsLockText.
  ["latexml.wasm", { repo: "wasm-latex", prefix: "wasm" }],
  ["latexml-glue.json", { repo: "wasm-latex", prefix: "glue" }],
  ...[["index.ts", "src/index.ts"], ["sync.ts", "src/sync.ts"], ["undo.ts", "src/undo.ts"], ["awareness.ts", "src/awareness.ts"],
    ["ephemeral.ts", "src/ephemeral.ts"], ["utils.ts", "src/utils.ts"], ["LICENSE", "LICENSE"]].map(([name, source]) => [`loro-codemirror/${name}`, { repo: LORO_REPO, prefix: "vendor", source }]),
]);
const SHA256 = /^[a-f0-9]{64}$/;

// Whether files under this prefix are staged for and accepted on the asset mirror.
// `glue` and `vendor` are build inputs, not releases, so they never go there.
export const isMirrored = (prefix) => prefix !== "glue" && prefix !== "vendor";

export function parseAssetsLockText(text) {
  const rows = text.split(/\r?\n/).map((raw) => {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return null;
    const fields = line.split(/\s+/);
    if (fields.length !== 4 || !SHA256.test(fields[3])) throw new Error("assets.lock contains a malformed entry");
    return { module: fields[0], repo: fields[1], tag: fields[2], sha256: fields[3] };
  }).filter(Boolean);
  const latex = rows.filter(({ module }) => module === "latex");
  const pinned = rows.filter(({ module }) => module !== "latex").map((row) => ({ ...row, prefix: PINNED_FILES.get(row.module)?.prefix }));
  if (latex.length !== 1 || latex[0].repo !== "wasm-latex" || pinned.length !== PINNED_FILES.size ||
      new Set(pinned.map(({ module }) => module)).size !== PINNED_FILES.size ||
      pinned.some(({ module, repo }) => PINNED_FILES.get(module)?.repo !== repo)) {
    throw new Error("assets.lock must contain exactly the required pinned files (wasm modules, editor fonts and the CodeMirror fork) once each plus one latex row");
  }
  const fork = pinned.filter(({ repo }) => repo === LORO_REPO);
  if (new Set(fork.map(({ tag }) => tag)).size !== 1) throw new Error(`assets.lock: every ${LORO_REPO} row must name the same commit`);
  if (!/^[a-f0-9]{40}$/.test(fork[0].tag)) throw new Error(`assets.lock: ${LORO_REPO} must be pinned to a full 40-character commit, not "${fork[0].tag}"`);
  return { text, rows, pinned, latex: latex[0] };
}

export async function parseAssetsLock(root) {
  return parseAssetsLockText(await readFile(join(root, "assets.lock"), "utf8"));
}
