// A pair of real Editors with Loro presence forwarded between them. Each
// combination checks the receiver's rendered peer cursor, not only the store.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { loroAlias, contentType } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-collaborator-cursors-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const wasm = Object.fromEntries(["typst", "typst-syntax", "org"].map(name => {
  const bytes = readFileSync(join(root, "web/wasm", `${name}.wasm`));
  return [name, { bytes, digest: createHash("sha256").update(bytes).digest("hex") }];
}));
writeFileSync(entry, [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/src/components/Editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(Object.fromEntries(Object.entries(wasm).map(([name, value]) => [name, `/wasm/${value.digest}/${name}.wasm`])))};`,
  `document.documentElement.dataset.theme = "librepaper"; document.documentElement.dataset.palette = "librepaper"; document.documentElement.dataset.mode = "light";`,
  `const peers = {}; let file;`,
  `const forward = (side, message) => { const other = peers[side === "left" ? "right" : "left"]; if (!other) return; if (message.type === "doc-update") other.session.apply(message.update); else if (message.type === "doc-presence") other.session.applyPresence(message.update); };`,
  `window.mountPeers = async () => {
    peers.left = { session: joinSession({ send: message => forward("left", message), mayEdit: true, name: "Left", accountId: "left", presenceId: () => "left-tab" }) };
    file = peers.left.session.addText("paper.md", "Alpha target omega.\\n\\nSecond paragraph.");
    peers.right = { session: joinSession({ send: message => forward("right", message), mayEdit: true, name: "Right", accountId: "right", presenceId: () => "right-tab" }) };
    peers.right.session.doc.import(peers.left.session.doc.export({ mode: "snapshot" }));
    for (const side of ["left", "right"]) {
      const host = document.createElement("main"); host.dataset.peer = side; host.style.cssText = "width:48vw;display:inline-block;vertical-align:top;"; document.body.append(host);
      peers[side].host = host;
      peers[side].component = createClassComponent({ component: Editor, target: host, props: { session: peers[side].session, format: "markdown", file, keys: "default", visual: true, imageUrl: async () => "", editable: true } });
    }
    await tick();
  };`,
  `window.setMode = async (side, visual) => { peers[side].component.$set({ visual }); await tick(); };`,
  `window.selectPeer = (side, from, to) => peers[side].component.selectIn(file, from, to);`,
  `window.insertPeer = (side, at, value) => { const text = peers[side].session.textOf(file); text.insert(at, value); peers[side].session.doc.commit(); };`,
  `window.peerPlace = side => { const other = peers[side === "left" ? "right" : "left"]; return peers[side].session.caretOf(other.session.doc.peerIdStr); };`,
  `window.peerText = side => peers[side].session.textOf(file).toString();`,
].join("\n"));

let server, browser;
try {
  await build({
    configFile: false, root: join(root, "web"),
    define: { __KATEX__: JSON.stringify("/katex/") }, resolve: { alias: loroAlias },
    plugins: [tailwindcss(), svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "cursors.js", cssFileName: "cursors" } },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (path.startsWith("/wasm/")) {
      const name = path.split("/").at(-1).replace(/\.wasm$/, "");
      if (wasm[name]) { response.setHeader("Content-Type", "application/wasm"); response.end(wasm[name].bytes); return; }
    }
    if (path.startsWith("/katex/")) {
      const file = join(katexDist, path.slice(7));
      if (file.startsWith(katexDist + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    }
    const file = join(output, path.slice(1));
    if (file.startsWith(output + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    response.setHeader("Content-Type", "text/html");
    response.end('<link rel="stylesheet" href="/cursors.css"><script type="module" src="/cursors.js"></script>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  browser = await chromium.launch({ executablePath: requireChromiumExecutable() });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(() => window.mountPeers());

  const source = "Alpha target omega.\n\nSecond paragraph.";
  const start = source.indexOf("target");
  const marker = (side, visual, selection) => `[data-peer="${side}"] ${visual ? `.pm-peer-${selection ? "selection" : "caret"}` : selection ? ".loro-selection" : ".loro-cursor"}`;
  for (const senderVisual of [false, true]) for (const receiverVisual of [false, true]) {
    await page.evaluate(async ({ senderVisual, receiverVisual }) => {
      await window.setMode("left", senderVisual);
      await window.setMode("right", receiverVisual);
    }, { senderVisual, receiverVisual });
    for (const [from, to] of [[start, start], [start, start + "target".length]]) {
      await page.evaluate(({ from, to }) => window.selectPeer("left", from, to), { from, to });
      await page.waitForFunction(({ from, to }) => {
        const place = window.peerPlace("right");
        return place?.anchor === from && place?.head === to;
      }, { from, to });
      await page.locator(marker("right", receiverVisual, from !== to)).first().waitFor({ state: "visible" });
    }
  }

  // A remote insertion before the selection moves both anchors while the
  // receiver is Visual. The same selection must survive its switch to Source.
  await page.evaluate(() => window.setMode("right", true));
  await page.evaluate(() => window.selectPeer("left", start, start + 6));
  await page.evaluate(() => window.insertPeer("right", 0, "New "));
  await page.waitForFunction(() => window.peerText("left").startsWith("New "));
  await page.waitForFunction(({ start }) => {
    const place = window.peerPlace("right");
    return place?.anchor === start + 4 && place?.head === start + 10;
  }, { start });
  await page.locator(marker("right", true, true)).first().waitFor({ state: "visible" });
  await page.evaluate(() => window.setMode("right", false));
  await page.locator(marker("right", false, true)).first().waitFor({ state: "visible" });
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  rmSync(temporary, { recursive: true, force: true });
}
