// From web/: Q2_ROOT=/tmp/q2-clean-out Q2_CORPUS=/path/to/corpus node tools/q2/corpus.mjs
// BROWSER overrides the Chromium executable. Output is anonymized JSONL.
// Uses only an in-memory VFS, with no Quarto CLI or source writes.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { chromium } from "playwright-core";
import { build } from "vite";
import { loroAlias } from "../../tests/helpers/loro.mjs";
import { q2BridgeAssets } from "./assets.mjs";
import { corpusProjects } from "./corpus-projects.mjs";

const { Q2_ROOT, Q2_CORPUS } = process.env;
if (!Q2_ROOT || !Q2_CORPUS) throw Error("Set Q2_ROOT and Q2_CORPUS");
const editorWorker = "/q2-preview-worker.js";
const safeMetadata = `execute:
  enabled: false
  eval: false
filters: []
`;
const metadata = `format:
  html:
    theme: none
    source-location: none
` + safeMetadata;
const assets = q2BridgeAssets();
for (const name of ["wasm_quarto_hub_client.js", "wasm_quarto_hub_client_bg.wasm"]) {
  assets.set("/pkg/" + name, await readFile(join(Q2_ROOT, "pkg", name)));
}
const worker = await readFile(new URL("./q2-preview-worker.js", import.meta.url), "utf8");
const marker = "    source-location: none\n";
if (!worker.includes(marker)) throw Error("Q2 worker metadata anchor missing");
assets.set(editorWorker, worker.replace(marker, marker + safeMetadata));
assets.set("/corpus-probe-worker.js", await readFile(new URL("./corpus-probe-worker.js", import.meta.url)));

const bundle = await build({
  root: resolve(import.meta.dirname, "../.."),
  configFile: false,
  plugins: [svelte()],
  resolve: { alias: loroAlias },
  publicDir: false,
  logLevel: "warn",
  define: {
    "import.meta.env.LP_Q2_VISUAL": "true",
    "import.meta.env.LP_Q2_WORKER": JSON.stringify(editorWorker),
  },
  build: {
    write: false,
    target: "es2022",
    rollupOptions: {
      input: resolve(import.meta.dirname, "corpus-client.js"),
      preserveEntrySignatures: "strict",
      output: { entryFileNames: "corpus-client.js" },
    },
  },
});
for (const item of [bundle].flat().flatMap(result => result.output)) {
  assets.set("/" + item.fileName, item.type === "chunk" ? item.code : item.source);
}
assets.set("/", "<!doctype html><meta charset=utf-8>");

function stripFences(source) {
  let fence;
  return source.split(/(?<=\n)/).filter(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      return false;
    }
    if (!marker) return true;
    fence = marker[1];
    return false;
  }).join("");
}

const frontMatter = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m;

function neutralTypstFormat(source) {
  return source.replace(frontMatter, (header, offset) => {
    if (offset !== 0 || /^x-lp-f:/m.test(header)) return header;
    return header.replace(/^format:(?=\s+(?:poster-)?typst:)/m, "x-lp-f:");
  });
}

function variants(source) {
  return [
    ["normalized-lf", source.replace(/\r\n?/g, "\n"), metadata],
    ["no-front-matter", source.replace(frontMatter, (match, offset) => offset === 0 ? "" : match), metadata],
    ["no-typst-format-same-width", neutralTypstFormat(source), metadata],
    ["toc-disabled", source, metadata + "toc: false\n"],
    ["no-fences", stripFences(source), metadata],
  ].filter(([, changed, override]) => changed !== source || override !== metadata);
}

const server = createServer((request, response) => {
  const path = request.url;
  if (request.method !== "GET" || !assets.has(path)) return response.writeHead(404).end();
  response.writeHead(200, {
    "Content-Type": path === "/" ? "text/html" : path.endsWith(".wasm") ? "application/wasm" : "text/javascript",
    "Content-Security-Policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'",
  });
  response.end(assets.get(path));
});
const report = value => console.log(JSON.stringify(value));
let browser;
try {
  await new Promise((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ready);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.BROWSER || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
  });
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.context().route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  await page.evaluate(async () => { window.measureQ2 = (await import("/corpus-client.js")).measure; });
  const measure = (project, override, editor) => page.evaluate(
    ([input, settings, validate]) => window.measureQ2(input, settings, validate),
    [project, override, editor],
  );
  for await (const project of corpusProjects(Q2_CORPUS)) {
    const { name, main, texts, corpus, corpusError } = project;
    if (corpusError) {
      report({ name, error: corpusError });
      continue;
    }
    try {
      const original = texts[main];
      const baseline = await measure({ main, texts }, metadata, true);
      report({ name, sourceBytes: Buffer.byteLength(original), corpus, ...baseline });
      if (baseline.error) {
        for (const [variant, changed, override] of variants(original)) {
          const variantTexts = { ...texts, [main]: changed };
          if (variant === "toc-disabled") {
            variantTexts["_quarto.yml"] = 'project:\n  type: default\n  render: ["**/*.qmd"]\nlink-citations: true\n' + override;
          }
          const probe = await measure({ main, texts: variantTexts }, override, true);
          report({ name, variant, sourceBytes: Buffer.byteLength(changed), ...probe });
        }
      }
    } catch {
      report({ name, error: "browser-evaluation-failed" });
    }
  }
} catch {
  report({ error: "corpus-harness-initialization-failed" });
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } finally {
    if (server.listening) await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}
