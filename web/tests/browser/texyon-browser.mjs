// Run the real TeXyoN worker through preview, an edit and PDF export.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { createServer } from "node:http";
import { assertFreshDist } from "../helpers/fresh-dist.mjs";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const dist = resolve(import.meta.dirname, "../../dist");
if (!existsSync(join(dist, "viewer.html"))) {
  console.log("texyon-browser: no built viewer at web/dist; skipping (run `bun run build` in web/)");
  process.exit(0);
}
assertFreshDist("texyon-browser");
const assetNames = readdirSync(join(dist, "assets"));
assert.ok(!assetNames.some((name) => /^texyon.*\.(wasm|gz)$/i.test(name)), "Compiler wasm and pack must come from the mirror");
const pins = readFileSync(resolve(import.meta.dirname, "../../../assets.lock"), "utf8")
  .split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim().split(/\s+/));
const modules = {};
const mirrorFiles = new Map();
for (const [name, key] of [["texyon.wasm", "texyon"], ["texyon-pack.tar.gz", "texyon-pack.tar.gz"]]) {
  const pin = pins.find((fields) => fields[0] === name);
  assert.ok(pin?.[3], `Missing ${name} pin`);
  const url = `/wasm/${pin[3]}/${name}`;
  modules[key] = url;
  mirrorFiles.set(url, resolve(import.meta.dirname, "../../wasm", name));
}
const chunk = readdirSync(join(dist, "assets")).find((name) => /^texyon-.*\.js$/.test(name));
assert.ok(chunk, "Missing TeXyoN adapter in web/dist/assets");

async function smoke(url, modules) {
  globalThis.LIBREPAPER_MODULES = modules;
  const adapter = await import(url);
  const frame = document.querySelector("iframe");
  const doc = frame.contentDocument;
  let generation = 0;
  const send = (message) => new Promise((resolve) => {
    const frameGeneration = ++generation;
    function drawn({ source, data }) {
      if (source !== frame.contentWindow || data?.type !== "viewer-drawn" || data.frameGeneration !== frameGeneration) return;
      removeEventListener("message", drawn);
      resolve();
    }
    addEventListener("message", drawn);
    frame.contentWindow.postMessage({ librepaper: true, frameGeneration, ...message }, location.origin);
  });
  let previous = [];
  const project = "texyon-smoke";
  const tree = (word) => ({
    main: "main.tex",
    texts: {
      "main.tex": String.raw`\documentclass{article}
\begin{document}
Page ${word}.
\newpage Page two.
\newpage Page three.
\end{document}`,
    },
    assets: {},
  });
  const preview = async (input) => {
    let complete;
    const allPages = new Promise((resolve) => { complete = resolve; });
    const onTail = (pages) => {
      if (pages.length === 3) complete(pages);
    };
    const result = await adapter.compile(input, { project, texyonPreview: { viewport: [0, 1], onTail } });
    if (!result.ok) throw new Error(result.log);
    if (result.pdf || !result.texyonPages[0]?.svg) throw new Error("Expected a live SVG preview");
    // A short document can finish in the first pass.
    onTail(result.texyonPages);
    const pages = await allPages;
    if (!pages.every((page) => page.svg?.includes("<svg"))) throw new Error("Missing page SVG");
    const changed = pages.flatMap(({ svg, size }, index) =>
      previous[index] === pages[index] ? [] : [{ index, svg, size }]);
    await send({ type: "texyon-pages", count: pages.length, changed });
    previous = pages;
    const images = [...doc.querySelectorAll("img.page")];
    if (images.length !== 3) throw new Error("Expected three SVG images");
    await Promise.all(images.map((image) => image.decode()));
    if (images.some((image) => !image.naturalWidth || !image.clientWidth)) throw new Error("Empty SVG image");
    return images[0].src;
  };
  try {
    const first = await preview(tree("one"));
    const image = doc.querySelector("img.page");
    const root = doc.documentElement;
    root.dataset.mode = "dark";
    root.toggleAttribute("data-invert", true);
    if (!frame.contentWindow.getComputedStyle(image).filter.includes("invert(1)")) throw new Error("SVG inversion missing");
    if (frame.contentWindow.getComputedStyle(image).backgroundColor !== "rgb(255, 255, 255)") throw new Error("SVG inversion needs a white base for transparent pixels");
    root.removeAttribute("data-invert");
    delete root.dataset.mode;
    if (!image.style.getPropertyValue("--page-height")) throw new Error("SVG presentation height missing");
    const originalStyle = image.style.cssText;
    image.style.height = "10px";
    image.style.setProperty("--page-height", "10px");
    root.classList.add("presenting");
    if (parseFloat(frame.contentWindow.getComputedStyle(image).marginTop) <= 0) throw new Error("Short SVG page is not centered in presentation");
    root.classList.remove("presenting");
    image.style.cssText = originalStyle;
    const pageTwo = doc.querySelector('img.page[data-page="2"]');
    if (!pageTwo) throw new Error("Missing second page image");
    pageTwo.scrollIntoView({ block: "start" });
    const mapped = await adapter.forwardSearch("main.tex", 3);
    if (!mapped || mapped.page !== 1 || !(await adapter.backwardSearch(mapped))?.line) throw new Error("Source mapping failed");
    const pageTwoTop = pageTwo.getBoundingClientRect().top;
    const edited = tree("updated");
    const changed = await preview(edited);
    if (!pageTwo.isConnected) throw new Error("Second page was unnecessarily replaced");
    if (Math.abs(pageTwo.getBoundingClientRect().top - pageTwoTop) > 1) {
      throw new Error("Scroll position moved away from page two after editing page one");
    }
    for (const name of await caches.keys()) {
      if (!name.startsWith("texyon-assets-")) continue;
      const cache = await caches.open(name);
      if ((await cache.keys()).some(request => decodeURIComponent(request.url).includes("blob:"))) {
        throw new Error("Transient verified assets remain in the TeXyoN cache");
      }
    }
    const exported = await adapter.compile(edited, { project });
    if (!exported.ok) throw new Error(exported.log);
    await send({ type: "preview", pdf: exported.pdf.slice().buffer });
    const originalTerminate = Worker.prototype.terminate;
    let terminations = 0;
    Worker.prototype.terminate = function () { terminations++; return originalTerminate.call(this); };
    try {
      await adapter.cancel();
      if (terminations !== 1) throw new Error("Cancellation did not terminate the resident worker");
    } finally { Worker.prototype.terminate = originalTerminate; }
    return {
      changed: first !== changed,
      header: new TextDecoder().decode(exported.pdf.slice(0, 5)),
      images: doc.querySelectorAll("img.page").length,
      pdfPages: doc.querySelectorAll(".page[data-page]").length,
      canvas: Boolean(doc.querySelector(".page canvas")),
    };
  } finally {
    await adapter.cancel();
  }
}

const types = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml",
};
const server = createServer((request, response) => {
  const path = new URL(request.url, base).pathname;
  if (path === "/") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end('<!doctype html><iframe src="/viewer.html" width="900" height="800"></iframe>');
    return;
  }
  const file = mirrorFiles.get(path) || join(dist, path);
  if (!existsSync(file)) return response.writeHead(404).end();
  response.setHeader("content-type", types[extname(file)] || "application/octet-stream");
  if (path === "/viewer.html") {
    response.end(readFileSync(file, "utf8").replace("</body>", `<script src="/frame.js?reader=${base}"></script></body>`));
    return;
  }
  response.end(readFileSync(file));
});

const scratch = mkdtempSync(join(tmpdir(), "librepaper-texyon-browser-"));
let base, tab;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  tab = await browser(process.argv[2] || "chromium", join(scratch, "profile"), 23000 + Math.floor(Math.random() * 1000));
  await tab.navigate(base);
  // A cold worker can outlast the driver's single evaluation timeout.
  await tab.evaluate(`void (${smoke})("/assets/${chunk}", ${JSON.stringify(modules)}).then(
    result => { window.smoke = result; },
    error => { window.smoke = { error: String(error.stack || error) }; }
  )`);
  const result = await until("TeXyoN preview and export", () => tab.evaluate("window.smoke"), 120000);
  assert.deepEqual(result, { changed: true, header: "%PDF-", images: 0, pdfPages: 3, canvas: true });
} finally {
  await tab?.close();
  server.close();
  removeTemporary(scratch);
}
