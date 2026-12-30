// Puts Mermaid where a document can fetch it from its own origin.
//
// The preview frame draws ```{mermaid} blocks, and Quarto's <pre class="mermaid">
// outputs, with this copy. The frame loads it lazily, only when a document
// has a diagram to draw, from the documents origin, so the application pins
// the diagram renderer with its own release instead of depending on a CDN.
//
// Two files are served. mermaid.min.js is Mermaid's IIFE build, which sets
// window.mermaid, with one line added. mermaid-math.min.js is built here from
// @mermaid-js/plugin-math and sets window.mermaidMath. It typesets the
// $$...$$ formulas in labels, and the frame loads it only for a diagram that
// has one. The ES module builds are for bundlers and are not served.
//
// The files land under /assets/, named for the version, so they are cached for
// a year like everything else the bundler puts there, and a new Mermaid is a
// new path rather than a cache to invalidate.
//
// Run after the vite builds, which empty dist/ before writing to it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { MERMAID_VERSION as version } from "./mermaid-path.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "node_modules/mermaid/dist");
const plugin = join(root, "node_modules/@mermaid-js/plugin-math");
const target = join(root, "dist/assets", `mermaid-${version}`);

mkdirSync(target, { recursive: true });

// On a page that has already loaded, Mermaid 13 draws every .mermaid element by
// itself as soon as its script has run, before the frame hears that it loaded.
// Only a call inside the same script is early enough to turn that off.
const mermaid = readFileSync(join(source, "mermaid.min.js"), "utf8");
writeFileSync(join(target, "mermaid.min.js"), `${mermaid}\nmermaid.initialize({ startOnLoad: false });\n`);

// A classic script, not a module: the frame reads window.mermaidMath.math.
await build({
  configFile: false,
  root,
  logLevel: "warn",
  publicDir: false,
  build: {
    outDir: target,
    emptyOutDir: false,
    target: "es2022",
    lib: {
      entry: fileURLToPath(import.meta.resolve("@mermaid-js/plugin-math")),
      formats: ["iife"],
      name: "mermaidMath",
      fileName: () => "mermaid-math.min.js",
    },
    rolldownOptions: { output: { exports: "named" } },
  },
});

// The plugin bundles MathJax (Apache-2.0), so its licence texts go at the top
// of the file. A "*/" in them would end the comment early, so it is escaped.
const notices = ["LICENSE", "THIRD_PARTY_NOTICES"]
  .map((name) => readFileSync(join(plugin, name), "utf8").trim().replaceAll("*/", "*\\/"))
  .join("\n\n");
const math = join(target, "mermaid-math.min.js");
writeFileSync(math, `/*!\n${notices}\n*/\n${readFileSync(math, "utf8")}`);

console.log(`mermaid ${version}: mermaid.min.js and mermaid-math.min.js -> dist/assets/mermaid-${version}/`);
