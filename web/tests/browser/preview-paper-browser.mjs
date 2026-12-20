// The preview follows the reader's paper in a real Chromium: a theme message
// sets the dark class and the paper colours, a document's own data-theme and
// author styles win over it, and highlight marks are painted again in the
// new paper's wash when the paper changes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { assertFreshDist } from "../helpers/fresh-dist.mjs";
import "../helpers/ts-resolve.mjs";

const { default: houseCss } = await import("../../src/lib/house-css.js");
const root = fileURLToPath(new URL("../../", import.meta.url));
const dist = join(root, "dist");
assert.ok(existsSync(join(dist, "frame.js")), "run `bun run build` first");
assertFreshDist("preview-paper-browser");
const temporary = mkdtempSync(join(tmpdir(), "librepaper-preview-paper-browser-"));

const types = { js: "text/javascript", css: "text/css", woff2: "font/woff2", html: "text/html" };
// The page is its own parent: the frame script takes messages from `parent`,
// which at the top level is the window itself, so the check plays the
// sidebar. The query string names this page's real origin, which is known
// only once the server has picked its port.
const shell = (origin) => `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>window.published=[];addEventListener("message",e=>{if(e.data&&e.data.librepaper&&e.data.type==="ready")window.published.push(e.data.text)});</script>
<script src="/frame.js?reader=${encodeURIComponent(origin)}"></script>
</body></html>`;

let server, page;
try {
  server = createServer((request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (path === "/") {
      response.setHeader("content-type", types.html);
      response.end(shell(`http://${request.headers.host}`));
      return;
    }
    const file = join(dist, path);
    if (!existsSync(file)) {
      response.statusCode = 404;
      response.end("not found");
      return;
    }
    response.setHeader("content-type", types[path.split(".").pop()] || "application/octet-stream");
    response.end(readFileSync(file));
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  page = await browser("chromium", join(temporary, "profile"), 22000 + Math.floor(Math.random() * 10000));
  await page.navigate(`http://127.0.0.1:${server.address().port}/`);
  await until("agent loaded", () => page.evaluate("window.published.length > 0"), 10000);

  const preview = (html, presentation, sources) => page.evaluate(`postMessage(${JSON.stringify({librepaper:true,type:"preview",html,presentation,sources})},"*")`);
  const theme = (mode, paper) => page.evaluate(`postMessage(${JSON.stringify({librepaper:true,type:"theme",mode,paper})},"*")`);
  const highlight = (ranges) => page.evaluate(`postMessage(${JSON.stringify({librepaper:true,type:"highlight",ranges})},"*")`);

  // Before any theme message the paper is light, and so is the preview.
  await preview("<!doctype html><html><head><title>P</title></head><body><p>Paper text.</p></body></html>");
  await until("paper text published", () => page.evaluate('window.published.at(-1) === "Paper text."'), 5000);
  assert.equal(await page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), false);
  assert.equal(await page.evaluate('getComputedStyle(document.body).backgroundColor'), "rgb(255, 255, 255)");
  assert.equal(await page.evaluate('getComputedStyle(document.body).color'), "rgb(0, 0, 0)");
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), "light");
  console.log("preview-paper-browser: light by default, before any theme message");

  // Dark paper: the class, the paper colours, and the scheme follow it. Images
  // stay white so a transparent plot drawn for white paper stays readable.
  await theme("dark", "dark");
  await until("dark class on", () => page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), 5000);
  await preview('<!doctype html><html><head><title>P</title></head><body><p>Paper text.</p><img id="plot" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></body></html>');
  await until("plot is in the preview", () => page.evaluate('document.getElementById("plot") !== null'), 5000);
  assert.equal(await page.evaluate('getComputedStyle(document.body).backgroundColor'), "rgb(28, 31, 30)");
  assert.equal(await page.evaluate('getComputedStyle(document.body).color'), "rgb(228, 231, 229)");
  assert.equal(await page.evaluate('getComputedStyle(document.documentElement).colorScheme'), "dark");
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), "dark");
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("plot")).backgroundColor'), "rgb(255, 255, 255)");
  console.log("preview-paper-browser: dark paper colours, scheme and data-theme, image stays white");

  // Code coloured for white paper: blocks stay light, inline code takes the
  // paper's ink on a faint chip.
  await preview('<!doctype html><html><head><title>P</title><style>code{background:#f2f4f7;color:rgb(125, 18, 186)}pre{background:#f2f4f7}pre code{background:none}</style></head><body><p>Some <code id="inline">code</code>.</p><pre id="block"><code>block</code></pre></body></html>');
  await until("code is in the preview", () => page.evaluate('document.getElementById("block") !== null'), 5000);
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("inline")).color'), "rgb(228, 231, 229)");
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("inline")).backgroundColor'), "rgba(255, 255, 255, 0.1)");
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("block")).backgroundColor'), "rgb(242, 244, 247)");
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("block")).color'), "rgb(26, 29, 33)");
  console.log("preview-paper-browser: inline code takes the dark ink, code blocks stay light");

  // A new preview does not lose the paper.
  await preview("<!doctype html><html><head><title>P</title></head><body><p>Still on paper.</p></body></html>");
  await until("second preview published", () => page.evaluate('window.published.at(-1) === "Still on paper."'), 5000);
  assert.equal(await page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), true);
  console.log("preview-paper-browser: dark paper survives a new preview");

  // The document's own data-theme wins, and the frame's comes back without it.
  await preview('<html data-theme="light"><head></head><body><p>Own theme.</p></body></html>');
  await until("own theme published", () => page.evaluate('window.published.at(-1) === "Own theme."'), 5000);
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), "light");
  assert.equal(await page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), true);
  await preview("<!doctype html><html><head><title>P</title></head><body><p>Frame theme.</p></body></html>");
  await until("frame theme published", () => page.evaluate('window.published.at(-1) === "Frame theme."'), 5000);
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), "dark");
  console.log("preview-paper-browser: the document's own data-theme wins, and the frame's returns without one");

  // Author styles are kept: the document's body rules are not overridden by
  // the preview canvas.
  await preview('<!doctype html><html><head><title>P</title><style>body{background:rgb(1, 2, 3);color:rgb(4, 5, 6)}</style></head><body><p>Author styled.</p></body></html>', "document");
  await until("author styled published", () => page.evaluate('window.published.at(-1) === "Author styled."'), 5000);
  assert.equal(await page.evaluate('getComputedStyle(document.body).backgroundColor'), "rgb(1, 2, 3)");
  assert.equal(await page.evaluate('getComputedStyle(document.body).color'), "rgb(4, 5, 6)");
  console.log("preview-paper-browser: author body styles are kept over the paper");

  // LaTeXML's colours follow the paper, not the system: its prefers-color-scheme
  // blocks are rewritten to key on the paper class, so the dark block applies
  // on dark paper and the light block on light paper, whatever the system says.
  await theme("dark", "dark");
  await until("dark class on for LaTeXML", () => page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), 5000);
  await preview('<!doctype html><html><head><title>P</title><style data-latexml-css="latexml.css">@media (prefers-color-scheme: light) { [style*="--ltx-fg-color:"] { color: var(--ltx-fg-color); } } @media (prefers-color-scheme: dark) { [style*="--ltx-fg-color:"] { color: rgb(1, 2, 3); } }</style></head><body><span id="ltx" style="--ltx-fg-color: rgb(200, 0, 0)">red</span></body></html>');
  await until("LaTeXML span is in the preview", () => page.evaluate('document.getElementById("ltx") !== null'), 5000);
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("ltx")).color'), "rgb(1, 2, 3)");
  await theme("light", "light");
  await until("dark class off for LaTeXML", () => page.evaluate('!document.documentElement.classList.contains("librepaper-dark")'), 5000);
  assert.equal(await page.evaluate('getComputedStyle(document.getElementById("ltx")).color'), "rgb(200, 0, 0)");
  await theme("dark", "dark");
  await until("dark class back on after LaTeXML", () => page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), 5000);
  assert.equal(await page.evaluate('document.querySelector(\'style[data-latexml-css]\').textContent.includes("prefers-color-scheme")'), false);
  console.log("preview-paper-browser: LaTeXML colours follow the paper, not the system");

  // The LaTeX author thanks marker stays beside the name in the shared house stylesheet.
  const authorHtml = `<!doctype html><html><head><style data-lp-house>${houseCss}</style></head><body><div class="ltx_title"><div class="ltx_authors"><span class="ltx_creator ltx_role_author"><span class="ltx_annotated_personname"><span id="author-name" class="ltx_personname">Ada Writer</span><span id="author-thanks" class="ltx_note ltx_note_frontmatter ltx_thanks_note ltx_role_thanks"><sup class="ltx_note_mark">*</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">*</sup>Department of Statistics.</span></span></span></span></span></div></div></body></html>`;
  await preview(authorHtml, "document");
  await until("LaTeX author note in preview", () => page.evaluate('document.getElementById("author-thanks") !== null'), 5000);
  const authorFlow = await page.evaluate(`(() => {
    const name = document.getElementById("author-name").getBoundingClientRect();
    const note = document.querySelector("#author-thanks > sup").getBoundingClientRect();
    return { display: getComputedStyle(document.getElementById("author-name")).display, nameRight: name.right, nameTop: name.top, noteLeft: note.left, noteTop: note.top };
  })()`);
  assert.equal(authorFlow.display, "inline", "the author name should remain inline beside its thanks marker");
  assert.ok(authorFlow.noteLeft >= authorFlow.nameRight - 1 && authorFlow.noteLeft < authorFlow.nameRight + 20 && authorFlow.noteTop < authorFlow.nameTop,
    `the author thanks marker is not inline and superscripted beside the name: ${JSON.stringify(authorFlow)}`);
  console.log("preview-paper-browser: LaTeX author thanks marker stays inline in the shared house style");

  // A wide image shrinks to fit the flow while preserving its aspect ratio.
  const wideImage = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800"><rect width="1600" height="800"/></svg>');
  await preview(`<html><body><p id="image-flow"><img src="data:image/svg+xml,${wideImage}" width="1600" height="800" alt="Wide figure"></p></body></html>`);
  await until("wide image loaded", () => page.evaluate('document.querySelector("#image-flow img")?.naturalWidth === 1600'), 5000);
  const imageSize = await page.evaluate(`(() => {
    const flow = document.querySelector("#image-flow");
    const { width, height } = flow.querySelector("img").getBoundingClientRect();
    return { width, height, available: flow.getBoundingClientRect().width };
  })()`);
  assert.ok(imageSize.width > 0 && imageSize.width <= imageSize.available);
  assert.ok(imageSize.width < 1600 && Math.abs(imageSize.width / 2 - imageSize.height) < 1);

  // Only Quarto interprets the width following this standalone image.
  const imageHtml = '<!doctype html><html><head></head><body><p data-sourcepos="1:1-1:30"><img data-sourcepos="1:1-1:19" alt="alt &lt;&amp;">{width=78%}</p></body></html>';
  await preview(imageHtml, undefined, ["example.qmd"]);
  await until("Quarto image becomes figure", () => page.evaluate('document.querySelector("figure img[data-sourcepos]") !== null'), 5000);
  const quartoFigure = await page.evaluate(`(() => {
    const figure = document.querySelector("figure");
    const image = figure?.querySelector("img");
    const caption = figure?.querySelector("figcaption");
    return { width: figure?.style.width || image?.style.width || "", alt: image?.getAttribute("alt"), caption: caption?.textContent, sourcepos: [figure?.getAttribute("data-sourcepos"), image?.getAttribute("data-sourcepos"), caption?.getAttribute("data-sourcepos")] };
  })()`);
  assert.equal(quartoFigure.width, "78%");
  assert.equal(quartoFigure.alt, "alt <&");
  assert.equal(quartoFigure.caption, "alt <&");
  assert.deepEqual(quartoFigure.sourcepos, ["1:1-1:30", "1:1-1:19", null]);

  await preview(imageHtml, undefined, ["example.md"]);
  await until("Markdown width literal retained", () => page.evaluate('document.querySelector("p")?.textContent === "{width=78%}"'), 5000);
  console.log("preview-paper-browser: Quarto image width and caption keep image source positions; Markdown stays literal");

  // Always light: the dark class goes, and the flow preview is white again.
  await theme("dark", "light");
  await until("dark class off", () => page.evaluate('!document.documentElement.classList.contains("librepaper-dark")'), 5000);
  await preview("<!doctype html><html><head><title>P</title></head><body><p>Light again.</p></body></html>");
  await until("light again published", () => page.evaluate('window.published.at(-1) === "Light again."'), 5000);
  assert.equal(await page.evaluate('getComputedStyle(document.body).backgroundColor'), "rgb(255, 255, 255)");
  console.log("preview-paper-browser: always light removes the dark paper");

  // Marks are painted again in the wash of the paper they are on.
  await theme("dark", "dark");
  await until("dark class back on", () => page.evaluate('document.documentElement.classList.contains("librepaper-dark")'), 5000);
  await preview("<!doctype html><html><head><title>P</title></head><body><p>Marked words here.</p></body></html>");
  await until("marked text published", () => page.evaluate('window.published.at(-1) === "Marked words here."'), 5000);
  await highlight([{ id: "a1", start: 0, end: 6, motivation: "commenting" }]);
  await until("mark painted", () => page.evaluate('document.querySelector("mark[data-librepaper]") !== null'), 5000);
  const darkWash = await page.evaluate('document.querySelector("mark[data-librepaper]").style.background');
  await theme("dark", "light");
  await until("mark repainted for light paper", () => page.evaluate(`document.querySelector("mark[data-librepaper]")?.style.background !== ${JSON.stringify(darkWash)}`), 5000);
  const lightWash = await page.evaluate('document.querySelector("mark[data-librepaper]").style.background');
  assert.notEqual(lightWash, darkWash);
  console.log(`preview-paper-browser: marks repaint with the paper (${darkWash} then ${lightWash})`);

  // Fonts handed to the frame are registered once, and a new preview keeps them.
  // The page starts with no fonts of its own, so the count starts at zero.
  const fontFile = readdirSync(join(dist, "assets")).find((name) => name.startsWith("source-serif-4-latin-wght-normal-") && name.endsWith(".woff2"));
  assert.ok(fontFile, "run `bun run build` first");
  const fontBase64 = readFileSync(join(dist, "assets", fontFile)).toString("base64");
  const serifCount = `[...document.fonts].filter((f) => f.family.replace(/["']/g, "") === "Source Serif 4").length`;
  const sendFonts = () => page.evaluate(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(fontBase64)}), (c) => c.charCodeAt(0));
    postMessage({ librepaper: true, type: "fonts", faces: [
      { family: "Source Serif 4", descriptors: { style: "normal", weight: "200 900", unicodeRange: "U+0000-00FF" }, data: bytes.slice().buffer },
      { family: "Broken", descriptors: { style: "normal", weight: "400" }, data: "not bytes" },
      { family: 42, descriptors: { style: "normal", weight: "400" }, data: bytes.slice().buffer },
    ] }, "*");
  })()`);
  await sendFonts();
  await until("font face registered", () => page.evaluate(`${serifCount} === 1`), 5000);
  assert.equal(await page.evaluate(serifCount), 1);
  assert.equal(await page.evaluate('[...document.fonts].some((f) => f.family.replace(/["\']/g, "") === "Broken")'), false);
  await sendFonts();
  await preview("<!doctype html><html><head><title>P</title></head><body><p>Fonts survive.</p></body></html>");
  await until("fonts preview published", () => page.evaluate('window.published.at(-1) === "Fonts survive."'), 5000);
  assert.equal(await page.evaluate(serifCount), 1);
  console.log("preview-paper-browser: fonts handed to the frame are registered once and survive a new preview");

  console.log("preview-paper-browser: paper colours, class, data-theme, author styles and marks follow the reader passed");
} finally {
  await page?.close?.();
  server?.close();
  removeTemporary(temporary);
}
