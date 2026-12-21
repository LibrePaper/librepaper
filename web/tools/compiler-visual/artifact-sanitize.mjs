// node tools/compiler-visual/artifact-sanitize.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { build } from "vite";

const bundle = await build({
  configFile: false,
  logLevel: "error",
  build: {
    write: false,
    lib: {
      entry: resolve(import.meta.dirname, "../../src/lib/compiler-visual/shared-html.js"),
      name: "sharedPreview",
      formats: ["iife"],
    },
  },
});
const script = [bundle].flat().flatMap(b => b.output).find(item => item.type === "chunk" && item.isEntry);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
});
try {
  const page = await browser.newPage();
  const requests = [];
  await page.route("**/*", route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.addScriptTag({ content: script.code });
  const result = await page.evaluate(async () => {
    const { sharedPreviewHtml } = window.sharedPreview;
    const url = "https://untrusted.invalid/resource";
    const active = `
      <script>parent.executed = true</script><script src="${url}"></script>
      <link rel="stylesheet" href="${url}"><style>@import "${url}";</style>
      <meta http-equiv="refresh" content="0;url=${url}">
      <iframe src="${url}"></iframe><object data="${url}"></object>
      <svg onload="parent.executed = true"><image href="${url}"/></svg>
      <img src="${url}" onerror="parent.executed = true">
    `;
    const stripped = sharedPreviewHtml(active);
    const html = sharedPreviewHtml(`<!doctype html><html><body>${active}
      <h1 data-sourcepos="1:1" style="background:url(${url})" onclick="parent.executed=true">Trial</h1>
      <a href="${url}">Link</a>
      <table><tr><td colspan="2">Cell</td></tr></table>
      <math display="block"><mfrac><mi href="${url}">x</mi><mn>2</mn></mfrac></math>
    </body></html>`);
    const frame = document.createElement("iframe");
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.srcdoc = html;
    document.body.append(frame);
    await loaded;
    const doc = frame.contentDocument;
    return {
      stripped,
      executed: Boolean(window.executed),
      unsafe: Boolean(doc.querySelector("script,link,style,meta,iframe,object,svg,img,[href],[src],[style],[onclick],[data-sourcepos]")),
      heading: doc.querySelector("h1")?.textContent,
      cell: doc.querySelector("table td[colspan='2']")?.textContent,
      math: doc.querySelector("math mfrac")?.textContent,
    };
  });
  assert.deepEqual(requests, []);
  assert.deepEqual(result, { stripped: null, executed: false, unsafe: false, heading: "Trial", cell: "Cell", math: "x2" });
} finally {
  await browser.close();
}
