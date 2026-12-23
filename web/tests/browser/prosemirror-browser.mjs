import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { rmSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { loroAlias, contentType } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { checkQ2Visual, q2VisualAssets } from "./q2-visual-matrix.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-q2-visual-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const mode = process.env.LIBREPAPER_Q2_VISUAL || "matrix";

const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { SvelteMap } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/reactivity/index-client.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import { LoroDoc, EphemeralStore } from "loro-crdt";`,
  `import { publishVisualSelection } from ${JSON.stringify(join(root, "web/src/lib/visual-presence.js"))};`,
  `import Editor from ${JSON.stringify(join(root, "web/src/components/Editor.svelte"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `import { compilerPage, installArtifactScope } from ${JSON.stringify(join(root, "web/src/lib/compiler-visual/engine.js"))};`,
  `import { surface } from ${JSON.stringify(join(root, "web/src/lib/compiler-visual/surface.js"))};`,
  `import { q2Draft } from ${JSON.stringify(join(root, "web/src/lib/compiler-visual/q2.js"))};`,
  `document.documentElement.dataset.theme = "librepaper"; document.documentElement.dataset.palette = "librepaper"; document.documentElement.dataset.mode = "light";`,
  `let current;`,
  `Object.assign(window, { compilerPage, q2Draft, installArtifactScope, surface });`,
  `window.mountCustomPaper = async (format, source, keys = "default", extraProps = {}) => {
    if (current) { current.component.$destroy(); current.session.leave(); current.host.remove(); current = null; }
    const host = document.createElement("main"); document.body.append(host);
    const session = joinSession({ send: () => {}, mayEdit: true });
    const file = session.addText(format === "html" ? "paper.html" : "paper.qmd", source);
    const props = { ...extraProps };
    if (props.testAssets) {
      const fixtures = props.testAssets; delete props.testAssets;
      for (const [path, { digest }] of Object.entries(fixtures)) session.putAsset(path, digest);
      props.compilerAssets = async digests => ({
        assets: Object.fromEntries(Object.keys(digests).filter(path => path in fixtures)
          .map(path => [path, Uint8Array.fromBase64(fixtures[path].base64)])), missing: [],
      });
    }
    if (props.savedQuarto) { props.quartoResults = window.readQuartoResults; delete props.savedQuarto; }
    if (props.testFiles) { for (const [path, text] of Object.entries(props.testFiles)) session.addText(path, text); delete props.testFiles; }
    const component = createClassComponent({ component: Editor, target: host, props: {
      session, format, file, keys, visual: true,
      imageUrl: async () => "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='50'/%3E",
      editable: true, ...props,
    } });
    await tick(); current = { host, session, file, component, format };
    return session.textOf(file).toString();
  };`,
  `window.editorComponent = () => current.component;
  window.activeFile = () => current.file;
  window.currentText = () => current.session.textOf(current.file).toString();
  window.injectPeerCursor = at => {
    const remote = new LoroDoc();
    remote.import(current.session.doc.export({ mode: "snapshot" }));
    const sender = new EphemeralStore(30000);
    publishVisualSelection(remote, remote.getMap("files").get(current.file), sender,
      { anchor: at, head: at }, { name: "Peer", colorClassName: "user-color-3b82f6" });
    current.session.ephemeral.apply(sender.encodeAll());
    sender.destroy();
  };
  window.fileText = id => current.session.textOf(id).toString();
  window.testFileId = path => current.session.idOf(path);
  window.remoteInsert = (text, at, file = current.file) => {
    const target = current.session.doc; const peer = new LoroDoc();
    peer.import(target.export({ mode: "snapshot" }));
    peer.getMap("files").get(file).insert(at, text); peer.commit();
    target.import(peer.export({ mode: "update", from: target.oplogVersion() }));
  };
  window.switchSource = async visual => { current.component.$set({ visual }); await tick(); };`,
  `const quartoResults = new SvelteMap();
  window.readQuartoResults = path => quartoResults.get(path) ?? null;
  window.saveQuartoResults = async (path, results) => { quartoResults.set(path, results); await tick(); };`,
].join("\n");
writeFileSync(entry, pageSource);

let server, browser;
try {
  const q2Assets = await q2VisualAssets();
  await build({
    configFile: false,
    root: join(root, "web"),
    define: {
      __KATEX__: JSON.stringify("/katex/"),
      "import.meta.env.LP_Q2_WORKER": JSON.stringify("/q2-preview-worker.js"),
    },
    resolve: { alias: loroAlias },
    plugins: [tailwindcss(), svelte()],
    logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "q2-visual-check.js", cssFileName: "q2-visual-check" } },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    const asset = q2Assets.get(path);
    if (asset) { response.setHeader("Content-Type", contentType(path)); response.end(asset); return; }
    if (path.startsWith("/katex/")) {
      const file = join(katexDist, path.slice("/katex/".length));
      if (file.startsWith(katexDist + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    }
    const file = join(output, path.slice(1));
    if (file.startsWith(output + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    response.setHeader("Content-Type", "text/html");
    response.end('<link rel="stylesheet" href="/q2-visual-check.css"><script type="module" src="/q2-visual-check.js"></script>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  browser = await chromium.launch({ executablePath: requireChromiumExecutable(), headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", error => { console.error(error); errors.push(error.message); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.q2WorkerPosts = 0;
    const WorkerClass = window.Worker;
    window.Worker = class extends WorkerClass {
      constructor(url, options) { super(url, options); this.q2 = new URL(url, location.href).pathname === "/q2-preview-worker.js"; }
      postMessage(...args) { if (this.q2) window.q2WorkerPosts++; return super.postMessage(...args); }
    };
  });
  await page.goto(origin);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await checkQ2Visual(page, mode);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  rmSync(temporary, { recursive: true, force: true });
}
