// Verify the ProseMirror surface stays connected to the same collaborative
// document as the existing CodeMirror editor.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";

import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { rmSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { loroAlias, contentType } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-prosemirror-browser-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const wasm = Object.fromEntries(["typst", "typst-syntax"].map(name => {
  const bytes = readFileSync(join(root, "web/wasm", name + ".wasm"));
  const digest = createHash("sha256").update(bytes).digest("hex");
  return [name, { bytes, digest }];
}));
const samples = {
  latex: { format: "latex", ext: "tex", source: String.raw`\documentclass{article}
\begin{document}
\section{Intro}
Editable LaTeX paragraph with \mystery[short]{opaque argument} intact.
\end{document}`, phrase: "intact." },
  typst: { format: "typst", ext: "typ", source: "= Intro\n\nEditable Typst paragraph with #mystery(value: [opaque]) intact.", phrase: "intact." },
  markdown: { format: "markdown", ext: "md", source: "---\ntitle: Local paper\n---\n\nEditable Markdown paragraph.\n\n```r\n#| echo: false\nx <- 1\n```", phrase: "Editable Markdown paragraph." },
  quarto: { format: "quarto", ext: "qmd", source: "---\ntitle: Quarto paper\nformat: html\n---\n\nEditable Quarto paragraph.\n\n![Caption](chart.svg){width=78%}\n\n```{r}\n#| echo: false\nx <- 1\n```", phrase: "Editable Quarto paragraph." },
};
const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import { LoroDoc } from "loro-crdt";`,
  `import Editor from ${JSON.stringify(join(root, "web/src/components/Editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const samples = ${JSON.stringify(samples)};`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(Object.fromEntries(Object.entries(wasm).map(([name, value]) => [name, `/wasm/${value.digest}/${name}.wasm`])))};`,
  `document.documentElement.dataset.theme = "librepaper"; document.documentElement.dataset.palette = "librepaper"; document.documentElement.dataset.mode = "light";`,
  `let current;`,
  `window.mountPaper = async name => { if (current) { current.component.$destroy(); current.session.leave(); current.host.remove(); } const spec=samples[name]; const host=document.createElement("main"); document.body.append(host); const session=joinSession({send:()=>{},mayEdit:true}); const file=session.addText("paper."+spec.ext,spec.source); const component=createClassComponent({component:Editor,target:host,props:{session,format:spec.format,file,visual:true,imageUrl:async () => "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='50'/%3E",editable:true}}); await tick(); current={host,session,file,component}; return session.textOf(file).toString(); };`,
  `window.currentText = () => current.session.textOf(current.file).toString();`,
  `window.remoteInsert = (text, at) => { const target=current.session.doc; const peer=new LoroDoc(); peer.import(target.export({mode:"snapshot"})); peer.getMap("files").get(current.file).insert(at,text); peer.commit(); target.import(peer.export({mode:"update",from:target.oplogVersion()})); };`,
  `window.switchSource = async visual => { current.component.$set({visual}); await tick(); };`,
].join("\n");
writeFileSync(entry, pageSource);

let server, browser;
try {
  await build({
    configFile: false, root: join(root, "web"),
    define: { __KATEX__: JSON.stringify("/katex/") }, resolve: { alias: loroAlias },
    plugins: [tailwindcss(), svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "prosemirror-check.js", cssFileName: "prosemirror-check" } },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (path.startsWith("/wasm/")) {
      const name = path.split("/").at(-1).replace(/\.wasm$/, "");
      if (wasm[name]) { response.setHeader("Content-Type", "application/wasm"); response.end(wasm[name].bytes); return; }
    }
    if (path.startsWith("/katex/")) {
      const file = join(katexDist, path.slice("/katex/".length));
      if (file.startsWith(katexDist + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    }
    const file = join(output, path.slice(1));
    if (file.startsWith(output + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    response.setHeader("Content-Type", "text/html"); response.end('<link rel="stylesheet" href="/prosemirror-check.css"><script type="module" src="/prosemirror-check.js"></script>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  browser = await chromium.launch({ executablePath: requireChromiumExecutable(), headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => { console.error(error); errors.push(error.message); });
  const address = server.address();
  await page.goto(`http://127.0.0.1:${address.port}/`);
  for (const [name, spec] of Object.entries(samples)) {
    await page.evaluate(name => window.mountPaper(name), name);
    console.log(name);
    const paragraph = page.locator(".ProseMirror p").filter({hasText: spec.phrase});
    if (name === "quarto") {
      const image = page.locator(".ProseMirror figure img");
      await image.waitFor();
      assert.equal(await image.evaluate(img => img.style.width), "78%");
    }
    await paragraph.click({position: {x: 4, y: 8}});
    await page.keyboard.press("End");
    await page.keyboard.type(" Local edit.");
    const edited = spec.source.replace(spec.phrase, spec.phrase + " Local edit.");
    assert.equal(await page.evaluate(() => window.currentText()), edited);
    await page.evaluate(() => window.switchSource(false));
    await page.locator(".cm-content").waitFor({state:"visible"});
    await page.evaluate(() => window.switchSource(true));
    await paragraph.waitFor();
    await page.evaluate(() => window.remoteInsert("Remote ", window.currentText().indexOf("Editable")));
    await page.waitForFunction(() => document.querySelector(".ProseMirror")?.textContent.includes("Remote Editable"));
    await paragraph.click({position: {x: 4, y: 8}});
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), spec.source.replace("Editable","Remote Editable"));
  }
  for (const [name, original, changed, expected, keyboardOpen] of [
    ["latex", String.raw`\mystery[short]{opaque argument}`, String.raw`\mystery[short]{updated argument}`, String.raw`\documentclass{article}
\begin{document}
\section{Intro}
Editable LaTeX paragraph with \mystery[short]{updated argument} intact.
\end{document}`, false],
    ["typst", "#mystery(value: [opaque])", "#mystery(value: [updated])", "= Intro\n\nEditable Typst paragraph with #mystery(value: [updated]) intact.", true],
  ]) {
    await page.evaluate(name => window.mountPaper(name), name);
    const atom = page.locator(".ProseMirror .pm-raw-inline").filter({hasText: original});
    await atom.waitFor();
    if (keyboardOpen) { await atom.focus(); await page.keyboard.press("Enter"); }
    else await atom.click();
    const dialog = page.locator(".pm-object-editor");
    const source = dialog.locator("textarea");
    await source.waitFor();
    assert.equal(await source.inputValue(), original);
    await source.fill(changed);
    await dialog.locator("button").first().click();
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), samples[name].source);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  rmSync(temporary, {recursive:true,force:true});
}
