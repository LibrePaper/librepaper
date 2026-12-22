// node parity.mjs (uses the fetched modules in web/wasm and the Quarto package from web/glue)
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "vite";
import { chromium } from "playwright-core";
import { q2Assets } from "../q2/assets.mjs";
import { modulePath } from "./assets.mjs";

const root = resolve(import.meta.dirname, "../..");
const formats = (process.env.FORMATS || "markdown,html,typst,quarto").split(",");
const edits = Number(process.env.EDITS || 3);
const words = Number(process.env.WORDS || 10000);
if (![edits, words].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Expected positive EDITS and WORDS");
const files = formats.includes("quarto") ? await q2Assets() : new Map();
const bundle = await build({
  root, configFile: false, publicDir: false, logLevel: "warn",
  define: {
    "globalThis.LIBREPAPER_MODULES": JSON.stringify(Object.fromEntries(["markdown", "typst", "citations"].map(name => ["visual-" + name, "/probes/visual-" + name + ".wasm"]))),
    "import.meta.env.LP_Q2_WORKER": JSON.stringify("/q2-preview-worker.js"),
    "import.meta.env.LP_OXIDE": '""',
  },
  build: {
    write: false, target: "es2022", minify: false,
    rollupOptions: { input: resolve(import.meta.dirname, "parity-client.js"),
      preserveEntrySignatures: "strict", output: { entryFileNames: "client.js" } },
  },
});
for (const item of [bundle].flat().flatMap(b => b.output))
  files.set("/" + item.fileName, item.type === "chunk" ? item.code : item.source);

async function input(format, large) {
  const ext = { markdown: "md", quarto: "qmd", html: "html", typst: "typ" }[format];
  const main = "librepaper." + ext;
  const project = { main, active: main, texts: {} };
  if (large) {
    const prose = "The tide rose slowly along the coast during the morning. ".repeat(10);
    const paragraphs = Array.from({ length: Math.ceil(words / 100) }, (_, i) =>
      prose.trim().split(" ").slice(0, words - i * 100).join(" "));
    paragraphs.splice(Math.floor(paragraphs.length / 2), 0, "Welcome to LibrePaper.");
    project.texts[main] = ext === "html" ? "<p>" + paragraphs.join("</p><p>") + "</p>" : paragraphs.join("\n\n");
    return { project };
  }
  const dir = resolve(root, "../docs/examples/tutorial-" + format);
  for (const path of await readdir(dir, { recursive: true })) {
    if (path.endsWith("." + ext) || path.endsWith(".bib"))
      project.texts[path] = await readFile(resolve(dir, path), "utf8");
  }
  const bytes = await readFile(resolve(dir, "librepaper-icon.png"));
  return { project, image: { data: bytes.toString("base64"), digest: createHash("sha256").update(bytes).digest("hex") } };
}

const server = createServer((request, response) => {
  const path = request.url.split("?")[0];
  if (path === "/") {
    response.writeHead(200, { "Content-Type": "text/html", "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" });
    return response.end("<!doctype html><body></body>");
  }
  response.setHeader("Content-Type", path.endsWith(".wasm") ? "application/wasm" : "text/javascript");
  if (/^\/probes\/visual-(markdown|typst|citations)\.wasm$/.test(path)) {
    const file = createReadStream(modulePath(path.slice("/probes/visual-".length, -".wasm".length)));
    file.on("error", () => response.headersSent ? response.destroy() : response.writeHead(404).end());
    response.on("close", () => file.destroy());
    return file.pipe(response);
  }
  if (!files.has(path)) return response.writeHead(404).end();
  response.end(files.get(path));
});

const browser = await chromium.launch({ args: ["--enable-precise-memory-info"], executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim() });
try {
  await new Promise((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ready);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  for (const format of formats) for (const large of [false, true]) {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const label = { format, extraWords: large ? words : 0, edits };
    try {
      await page.goto(origin);
      const result = await page.evaluate(async args => (await import("/client.js")).measure(args),
        { ...await input(format, large), format, edits });
      console.log(JSON.stringify({ ...label, ...result }));
    } catch (error) {
      console.log(JSON.stringify({ ...label, error: String(error) }));
      process.exitCode = 1;
    } finally { await page.close(); }
  }
} finally {
  server.close();
  server.closeAllConnections();
  await browser.close();
}
