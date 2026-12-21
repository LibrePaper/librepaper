// node tools/compiler-visual/artifact-browser.mjs (authored HTML needs no WASM)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { text } from "node:stream/consumers";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { build } from "vite";

const root = resolve(import.meta.dirname, "../..");
const bundle = await build({
  root, configFile: false, publicDir: false, logLevel: "warn",
  define: {
    "import.meta.env.LP_COMPILER_VISUAL": '"/probes"',
    "import.meta.env.LP_OXIDE": '""',
  },
  build: {
    write: false, target: "es2022",
    rollupOptions: {
      input: {
        engine: resolve(root, "src/lib/compiler-visual/engine.js"),
        cache: resolve(root, "src/lib/reader/preview-cache.js"),
      },
      preserveEntrySignatures: "strict", output: { entryFileNames: "[name].js" },
    },
  },
});
const files = new Map();
for (const item of [bundle].flat().flatMap(b => b.output))
  files.set("/" + item.fileName, item.type === "chunk" ? item.code : item.source);

const endpoint = /^\/api\/documents\/trial\/render-cache\?key=[a-f0-9]{64}$/;
const stored = new Map();
const requests = [];
const server = createServer(async (req, res) => {
  if (req.url === "/") return res.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html>");
  if (files.has(req.url)) return res.writeHead(200, { "Content-Type": "text/javascript" }).end(files.get(req.url));
  if (endpoint.test(req.url)) {
    requests.push(req.method);
    if (req.method === "PUT") {
      stored.set(req.url, await text(req));
      return res.writeHead(204).end();
    }
    if (req.method === "GET" && stored.has(req.url))
      return res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end(stored.get(req.url));
  }
  res.writeHead(404).end();
});

async function setup(page, writer) {
  await page.evaluate(async writer => {
    const { compilerPage, installArtifactScope } = await import("/engine.js");
    const { flushAll } = await import("/cache.js");
    const cleanup = installArtifactScope({
      id: "trial:1", slug: "trial", headers: () => ({}), canShare: () => writer,
    });
    let attempts = 0;
    if (!writer) window.Worker = class {
      constructor() { attempts++; throw Error("Worker disabled"); }
    };
    window.trial = async ({ source, mode }) => {
      const tree = { main: "index.html", texts: { "index.html": source } };
      const options = mode === "background" ? { background: true, current: () => true }
        : mode === "preview" ? { preview: true } : {};
      const before = attempts;
      const start = performance.now();
      const result = await compilerPage(tree, "", options);
      return { result, ms: performance.now() - start, blocked: attempts - before };
    };
    window.finish = async () => { await flushAll(); cleanup(); };
  }, writer);
}

const html = "<!doctype html><html><body><h1>Trial</h1><p>Hello 🌊 &amp; café.</p></body></html>";
async function render(page, mode, source = html) {
  const { result, ms, blocked } = await page.evaluate(args => window.trial(args), { source, mode });
  console.log({ mode, ms, blocked });
  assert.equal(blocked, mode.endsWith("miss") ? 1 : 0);
  return result;
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
});
try {
  await new Promise((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ready);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  // browser.newPage creates an isolated context, including its own IndexedDB.
  const writer = await browser.newPage();
  const peer = await browser.newPage();
  await Promise.all([writer.goto(origin), peer.goto(origin)]);
  await setup(writer, true);
  const [put, local] = await Promise.all([
    writer.waitForResponse(r => r.request().method() === "PUT", { timeout: 10000 }),
    render(writer, "background"),
  ]);
  assert.equal(put.status(), 204);
  assert.ok(local.map.nodes.length);
  assert.deepEqual([...stored.values()], [local.html]);
  await writer.evaluate(() => window.finish());
  await writer.reload();
  await setup(writer, false);
  const restored = await render(writer, "restored");
  assert.equal(restored.html, local.html);
  assert.deepEqual(restored.map, local.map);
  assert.equal(await render(writer, "changed-miss", html.replace("Hello", "Salut")), null);

  await setup(peer, false);
  const gets = requests.filter(method => method === "GET").length;
  const shared = await render(peer, "preview");
  assert.equal(shared.shared, true);
  assert.equal(shared.html, local.html);
  assert.ok(!shared.map);
  assert.equal(requests.filter(method => method === "GET").length, gets + 1);
  assert.equal(await render(peer, "visual-miss"), null);
  await Promise.all([writer, peer].map(page => page.evaluate(() => window.finish())));
  assert.equal(requests.filter(method => method === "PUT").length, 1);
  console.log({ requests, htmlBytes: Buffer.byteLength(local.html) });
} finally {
  await browser.close();
  server.close();
}
