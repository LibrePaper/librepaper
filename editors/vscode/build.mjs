import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const sourceMedia = join(root, "media");
const media = join(root, "out", "media");

await build({
  entryPoints: [join(root, "src", "extension.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "es2020",
  external: ["vscode"],
  outfile: join(root, "out", "extension.js"),
  sourcemap: true,
  legalComments: "eof",
});

await rm(media, { recursive: true, force: true });
await mkdir(media, { recursive: true });
await build({
  entryPoints: [join(sourceMedia, "preview.js")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2020",
  external: ["./pdf.mjs"],
  outfile: join(media, "preview.js"),
  legalComments: "eof",
});
await cp(join(sourceMedia, "preview.css"), join(media, "preview.css"));
await cp(join(root, "node_modules", "pdfjs-dist", "build", "pdf.mjs"), join(media, "pdf.mjs"));
await cp(join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.mjs"), join(media, "pdf.worker.mjs"));
await mkdir(join(media, "katex"), { recursive: true });
await cp(join(root, "node_modules", "katex", "dist", "katex.min.css"), join(media, "katex", "katex.min.css"));
await cp(join(root, "node_modules", "katex", "dist", "fonts"), join(media, "katex", "fonts"), { recursive: true });
