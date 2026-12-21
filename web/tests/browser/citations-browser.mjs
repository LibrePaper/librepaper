import { compilerVisualHarness } from "../helpers/compiler-visual.mjs";
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromiumTargets, spawnChromium, removeTemporary, stopBrowserProcess } from "../helpers/browser-driver.mjs";
import { loroAlias } from "../helpers/loro.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-citations-check-"));
const output = join(temporary, "build"), profile = join(temporary, "chrome"), entry = join(temporary, "entry.js");
const port = 22000 + Math.floor(Math.random() * 1000);
// The renderer checks a module against the digest in its URL, as the mirror lays it out.
const bibliographyBytes = readFileSync(join(root, "web/wasm/bibliography.wasm"));
const bibliographyUrl = `/wasm/${createHash("sha256").update(bibliographyBytes).digest("hex")}/bibliography.wasm`;
const compiler = compilerVisualHarness(root, ["markdown", "citations"]);
const imports = (path) => JSON.stringify(join(root, path));
writeFileSync(entry, [
  "import { tick } from " + imports("web/node_modules/svelte/src/index-client.js") + ";",
  "import { EditorView } from " + imports("web/node_modules/@codemirror/view/dist/index.js") + ";",
  "import { Transaction } from " + imports("web/node_modules/@codemirror/state/dist/index.js") + ";",
  "import { createClassComponent } from " + imports("web/node_modules/svelte/src/legacy/legacy-client.js") + ";",
  "import { join as joinSession } from " + imports("web/src/lib/collab.js") + ";",
  "import { projectDirectory } from " + imports("web/src/lib/projection.js") + ";",
  "import { configure as configureDesktop } from " + imports("web/src/lib/desktop/client.js") + ";",
  "import { LoroDoc, LoroText } from \"loro-crdt\";",
  "import Editor from " + imports("web/src/components/Editor.svelte") + ";",
  `globalThis.LIBREPAPER_MODULES = { bibliography: ${JSON.stringify(bibliographyUrl)} };`,
  "const session = joinSession({ send: () => {}, mayEdit: true });",
  "const paper = session.addText('paper.md', '---\\nbibliography: refs.bib\\n---\\n\\nSee ');",
  "session.addText('refs.bib', '@article{smith2020, author={Jane Smith}, title={A Study of Rivers}, year={2020}, journal={Nature}}');",
  "createClassComponent({ component: Editor, target: document.body, props: { session, format: 'markdown', file: paper, entry: 'paper.md' } });",
  "window.citationReady = async () => { await tick(); return Boolean(document.querySelector('.cm-editor')); };",
  "window.citationPrepare = () => { const view = EditorView.findFromDOM(document.querySelector('.cm-editor')); view.dispatch({ selection: { anchor: view.state.doc.length } }); view.focus(); };",
  "window.citationPoint = (word) => { const view = EditorView.findFromDOM(document.querySelector('.cm-editor')); const box = view.coordsAtPos(view.state.doc.toString().indexOf(word) + 3); return { x: box.left + 1, y: (box.top + box.bottom) / 2 }; };",
  "window.citationState = () => { const view = EditorView.findFromDOM(document.querySelector('.cm-editor')); return { popup: Boolean(document.querySelector('.cm-tooltip-autocomplete')), popupText: document.querySelector('.cm-tooltip-autocomplete')?.textContent || '', text: view.state.doc.toString() }; };",
  `window.zoteroImportCheck = async (change = "") => {
    const value = joinSession({ send: () => {}, mayEdit: true });
    const paper = value.addText("paper.md", "See ");
    const selected = change === "delete" || change === "replace-bib" ? "b.bib" : undefined;
    const bib = selected ? value.addText(selected, "Original.") : null;
    if (selected) value.addText("a.bib", "Other.");
    const fetchBefore = globalThis.fetch;
    const zoteroCalls = [];
    const bibliographyReports = [];
    let startFetch, finishFetch;
    const started = new Promise(resolve => { startFetch = resolve; });
    const waitForReplacement = new Promise(resolve => { finishFetch = resolve; });
    const host = document.createElement("section");
    document.body.append(host);
    const editor = createClassComponent({ component: Editor, target: host, props: {
      session: value, format: "markdown", file: paper, entry: "paper.md", me: { who: "me", author: "Me" },
      analyze: async () => ({ entries: [], diagnostics: [] }),
      onbibliography: (report) => bibliographyReports.push(report),
    } });
    try {
      configureDesktop({ project: "paper", origin: location.origin });
      window.__LIBREPAPER_DESKTOP__ = { base: "http://lp-local.localhost/", version: "test" };
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith("/librepaper/local/capabilities")) return new Response(JSON.stringify({ builders: [] }), { status: 200, headers: { "content-type": "application/json" } });
        if (url.includes("/zotero/")) zoteroCalls.push({ url, authorization: init?.headers?.Authorization || "" });
        if (url.includes("/zotero/search?")) return new Response(JSON.stringify({ entries: [{
          citation_key: "Riv2024", authors: ["Jane Smith"], title: "Rivers", year: "2024", item_type: "article", zotero_item: "ITEM123",
        }] }), { status: 200, headers: { "content-type": "application/json" } });
        if (url.includes("/zotero/items/ITEM123")) {
          if (change) {
            startFetch();
            await waitForReplacement;
          }
          return new Response(JSON.stringify({
            citation_key: "Riv2024", zotero_item: "ITEM123",
            bibtex: "@article{Riv2024,\\n  title={Rivers},\\n  x-librepaper-zotero-item={ITEM123}\\n}\\n",
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return fetchBefore(input, init);
      };
      await tick();
      if (change) {
        const before = value.textOf(paper).id;
        const context = change === "replace-paper" ? undefined : editor.getInsertContext();
        if (change !== "replace-paper" && !context) throw new Error("Missing citation dialog context");
        const pending = editor.importZoteroItems([{ zotero_item: "ITEM123", key: "Riv2024" }], selected, context)
          .then(() => "", error => error.message);
        await Promise.race([started, pending.then(error => {
          throw new Error("Zotero import completed before requesting the item: " + error);
        })]);
        if (change === "close") {
          editor.releaseInsertContext(context);
        } else {
          const peer = new LoroDoc();
          peer.import(value.doc.export({ mode: "update" }));
          const files = peer.getMap("files");
          if (change === "delete") {
            files.delete(bib);
            peer.getMap("paths").delete(bib);
          } else {
            files.setContainer(bib ?? paper, new LoroText()).insert(0, "Replacement.");
          }
          peer.commit();
          value.doc.import(peer.export({ mode: "update", from: value.doc.oplogVersion() }));
        }
        await tick();
        const view = EditorView.findFromDOM(host.querySelector(".cm-editor"));
        const rebound = view.state.doc.toString() === (change === "replace-paper" ? "Replacement." : "See ");
        finishFetch();
        return {
          error: await pending,
          rebound,
          replaced: value.textOf(paper).id !== before,
          text: value.textOf(paper).toString(),
          bibliography: value.idOf("references.bib"),
          first: value.textOf(value.idOf("a.bib"))?.toString() ?? "",
          selected: value.textOf(value.idOf("b.bib"))?.toString() ?? "",
        };
      }
      editor.startTracking();
      await tick();
      const view = EditorView.findFromDOM(host.querySelector(".cm-editor"));
      const at = view.state.doc.length;
      view.dispatch({ changes: { from: at, insert: "@Riv" }, selection: { anchor: at + 4 }, annotations: Transaction.userEvent.of("input.type") });
      view.focus();
      // Completion offers the project's keys only, so typing a citation never asks Zotero.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const searchedWhileTyping = zoteroCalls.some((call) => call.url.includes("/zotero/search?"));
      const keys = await editor.importZoteroItems([{ zotero_item: "ITEM123", key: "Riv2024" }]);
      const projection = projectDirectory(value.doc, null);
      const entries = [...value.doc.getMap("changes").values()];
      return {
        keys,
        searchedWhileTyping,
        text: value.textOf(paper).toString(),
        paperId: paper,
        bib: [...projection.files].find(([path]) => path === "references.bib")?.[1].id || "",
        bibliography: projection.texts.get("references.bib") || "",
        changeCount: entries.length,
        changeFiles: [...new Set(entries.map((entry) => (typeof entry.get === "function" ? entry.get("file") : entry.file)))],
      };
    } finally {
      globalThis.fetch = fetchBefore;
      delete window.__LIBREPAPER_DESKTOP__;
      editor.$destroy();
      host.remove();
      value.leave();
    }
  };`,
  `window.bibliographyFrontmatterCheck = async ({ visual = false, doi = false } = {}) => {
    const value = joinSession({ send: () => {}, mayEdit: true });
    const original = visual ? "See **rivers** today." : "";
    const originalBib = "@article{smith2020, title={Existing reference}}";
    const paper = value.addText("paper.md", original);
    const bib = visual && !doi ? value.addText("refs.bib", originalBib) : null;
    const fetchBefore = globalThis.fetch;
    const host = document.createElement("section");
    document.body.append(host);
    const editor = createClassComponent({ component: Editor, target: host, props: {
      session: value, format: "markdown", file: paper, entry: "paper.md", visual, me: { who: "me", author: "Me" },
      analyze: async () => ({ entries: [], diagnostics: [] }),
    } });
    try {
      globalThis.fetch = async (input, init) => {
        if (String(input).includes("/zotero/items/ITEM123")) return new Response(JSON.stringify({
          citation_key: "Riv2024", zotero_item: "ITEM123", bibtex: "@article{Riv2024,\\n  title={Rivers}\\n}\\n",
        }), { status: 200, headers: { "content-type": "application/json" } });
        if (String(input).includes("/zotero/items/ITEM456")) return new Response(JSON.stringify({
          citation_key: "Riv2024", zotero_item: "ITEM456", bibtex: "@article{Riv2024,\\n  title={River Basins}\\n}\\n",
        }), { status: 200, headers: { "content-type": "application/json" } });
        return fetchBefore(input, init);
      };
      configureDesktop({ project: "paper", origin: location.origin });
      window.__LIBREPAPER_DESKTOP__ = { base: "http://lp-local.localhost/", version: "test" };
      await tick();
      if (visual) {
        for (let attempt = 0; attempt < 100 && !editor.activeSelection(); attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      if (doi) {
        const entries = [
          { doi: "10.1000/rivers", key: "rivers", bibtex: "@article{rivers, title={Rivers}, doi={10.1000/rivers}}" },
          { doi: "10.1000/basins", key: "basins", bibtex: "@article{basins, title={River Basins}, doi={10.1000/basins}}" },
        ];
        let refused = false;
        try {
          await editor.importDoiEntries([entries[0], { ...entries[1], key: null }]);
        } catch {
          refused = true;
        }
        const before = { text: value.textOf(paper).toString(), bibliography: value.idOf("references.bib") };
        const keys = await editor.importDoiEntries(entries);
        await tick();
        const projection = projectDirectory(value.doc, null);
        return { refused, before, keys, text: value.textOf(paper).toString(), bibliography: projection.texts.get("references.bib") };
      }
      if (visual) {
        editor.startTracking();
        await tick();
        const from = original.indexOf("rivers");
        editor.selectIn(paper, from + "rivers".length, from);
        const sources = () => [value.textOf(paper).toString(), value.textOf(bib).toString()];
        const selection = () => {
          const mapped = editor.activeSelection();
          return mapped && {
            anchor: mapped.anchor,
            head: mapped.head,
            source: sources()[0].slice(mapped.from, mapped.to),
            visible: window.getSelection()?.toString(),
          };
        };
        async function waitForSelection() {
          for (let attempt = 0; attempt < 200; attempt++) {
            const projected = document.querySelector('.compiler-visual[aria-readonly="false"]')?.textContent.includes("rivers");
            if (projected && selection()?.visible === "rivers") return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error("Visual citation selection did not reconcile");
        }
        // selectIn only requests the source range.  Wait for the real
        // compiler projection and its reconciliation to install the DOM
        // selection before taking the first snapshot.
        await waitForSelection();
        const changeEntries = () => [...value.doc.getMap("changes").values()];
        const before = selection();
        const keys = await editor.importZoteroItems([
          { zotero_item: "ITEM123", key: "Riv2024" },
          { zotero_item: "ITEM456", key: "Riv2024" },
        ], "refs.bib");
        await waitForSelection();
        const imported = sources();
        const after = selection();
        const changeFiles = [...new Set(changeEntries().map((entry) => (typeof entry.get === "function" ? entry.get("file") : entry.file)))];
        for (let attempt = 0; attempt < 200 && !editor.editAvailability().undo; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
        if (!editor.editAvailability().undo) throw new Error("Undo unavailable after Visual import " + JSON.stringify(editor.editAvailability()));
        await editor.editCommand("undo");
        await tick();
        return { before, keys, imported, after, changeFiles, paper, bib, undone: sources(), remainingChanges: changeEntries().length };
      }
      const view = EditorView.findFromDOM(host.querySelector(".cm-editor"));
      view.dispatch({ selection: { anchor: 0 } });
      await editor.importZoteroItems([{ zotero_item: "ITEM123", key: "Riv2024" }]);
      return { text: view.state.doc.toString(), head: view.state.selection.main.head };
    } finally {
      globalThis.fetch = fetchBefore;
      delete window.__LIBREPAPER_DESKTOP__;
      editor.$destroy();
      host.remove();
      value.leave();
    }
  };`,
].join("\n"));
let server, browser, socket;
try {
  await build({ configFile: false, root: join(root, "web"), define: compiler.define, resolve: { alias: loroAlias }, plugins: [svelte()], logLevel: "error", build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "citations-check.js" } } });
  server = createServer((request, response) => {
    if (request.url === bibliographyUrl) { response.setHeader("Content-Type", "application/wasm"); response.end(bibliographyBytes); return; }
    if (compiler.serve(request, response)) return;
    const file = join(output, request.url.slice(1));
    if (request.url !== "/" && existsSync(file)) { response.setHeader("Content-Type", "text/javascript"); response.end(readFileSync(file)); }
    else { response.setHeader("Content-Type", "text/html"); response.end("<body><script type=\"module\" src=\"/citations-check.js\"></script></body>"); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const httpPort = server.address().port;
  browser = spawnChromium(profile, port, ["--headless=new", "--no-sandbox", "--disable-gpu"]);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let info;
  for (let attempt = 0; attempt < 100; attempt++) { try { info = await chromiumTargets(profile, port); break; } catch { await wait(50); } }
  const page = info?.find((target) => target.type === "page");
  if (!page) throw new Error("Chromium did not expose a page target");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0; const pending = new Map();
  socket.addEventListener("message", (event) => { const message = JSON.parse(event.data); const resolve = pending.get(message.id); if (resolve) { pending.delete(message.id); resolve(message); } });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const message = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (message.result?.exceptionDetails) throw new Error(JSON.stringify(message.result.exceptionDetails)); return message.result.result.value; };
  await send("Page.navigate", { url: "http://127.0.0.1:" + httpPort + "/" });
  for (let attempt = 0; attempt < 100 && !(await evaluate("typeof citationReady === 'function' && citationReady()")); attempt++) await wait(50);
  await evaluate("citationPrepare()");
  await send("Input.insertText", { text: "@" });
  await send("Input.insertText", { text: "Rivers" });
  let state;
  for (let attempt = 0; attempt < 100; attempt++) { state = await evaluate("citationState()"); if (state.popup) break; await wait(50); }
  assert.equal(state.popup, true, "typing @ and Rivers should open the picker");
  assert.match(state.popupText, /Smith.*Rivers/);
  assert.equal(state.text, "---\nbibliography: refs.bib\n---\n\nSee @Rivers");
  await wait(100);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await wait(300);
  state = await evaluate("citationState()");
  assert.equal(state.popup, false, "accepting a citation should close the picker");
  assert.equal(state.text, "---\nbibliography: refs.bib\n---\n\nSee @smith2020");
  await send("Input.insertText", { text: " " });
  await wait(300);
  state = await evaluate("citationState()");
  assert.equal(state.popup, false, "a space after an accepted key should not reopen the picker");
  assert.equal(state.text, "---\nbibliography: refs.bib\n---\n\nSee @smith2020 ");
  console.log("citations-browser: analyzer-backed @ Rivers picker opened, inserted Smith, and stayed closed");
  await send("Input.insertText", { text: "and @nobody2001." });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  let missing = [];
  for (let attempt = 0; attempt < 60; attempt++) { missing = await evaluate("[...document.querySelectorAll('.cm-citation-missing')].map((node) => node.textContent)"); if (missing.length) break; await wait(50); }
  assert.deepEqual(missing, ["nobody2001"], "only the key with no entry should be underlined");
  const point = await evaluate("citationPoint('smith2020')");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
  let card = "";
  for (let attempt = 0; attempt < 60; attempt++) { card = await evaluate("document.querySelector('.cm-citation-card')?.textContent || ''"); if (card) break; await wait(50); }
  assert.match(card, /Smith.*Rivers/, "hovering a known key should show its entry");
  console.log("citations-browser: an unknown key is underlined and a known key shows its entry on hover");
  const zotero = await evaluate("zoteroImportCheck()");
  assert.match(zotero.text, /bibliography: references\.bib/);
  assert.deepEqual(zotero.keys, ["Riv2024"], "the import returns the key it wrote");
  assert.equal(zotero.searchedWhileTyping, false, "typing a citation searched Zotero");
  assert.notEqual(zotero.bib, "", "the Zotero import did not create references.bib");
  assert.match(zotero.bibliography, /x-librepaper-zotero-item=\{ITEM123\}/);
  assert.ok(zotero.changeCount > 0, "the tracked import recorded no change");
  assert.deepEqual(zotero.changeFiles, [zotero.paperId], "the tracked import recorded a change in another file");
  console.log("citations-browser: tracked Zotero imports are recorded as changes");
  for (const change of ["replace-paper", "delete", "replace-bib", "close"]) {
    const result = await evaluate(`zoteroImportCheck(${JSON.stringify(change)})`);
    assert.deepEqual(result, {
      error: "The document changed while Zotero answered. Try again.",
      rebound: true,
      replaced: change === "replace-paper",
      text: change === "replace-paper" ? "Replacement." : "See ",
      bibliography: "",
      first: change === "delete" || change === "replace-bib" ? "Other." : "",
      selected: change === "replace-bib" ? "Replacement." : "",
    }, change);
  }
  const front = await evaluate("bibliographyFrontmatterCheck()");
  assert.match(front.text, /^---\nbibliography: references\.bib\n---\n/);
  assert.equal(front.head, front.text.length, "the caret moved past the frontmatter the import added");
  console.log("citations-browser: an import into an empty file leaves the caret below its new frontmatter");
  const visual = await evaluate("bibliographyFrontmatterCheck({ visual: true })");
  const body = "See **rivers** today.";
  const originalBib = "@article{smith2020, title={Existing reference}}";
  const beforeHead = body.indexOf("rivers");
  assert.deepEqual(visual.before, { anchor: beforeHead + "rivers".length, head: beforeHead, source: "rivers", visible: "rivers" });
  assert.deepEqual(visual.keys, ["Riv2024", "Riv2024a"]);
  assert.match(visual.imported[0], /^---\nbibliography: refs\.bib\n---\n/);
  assert.ok(visual.imported[0].endsWith(body));
  assert.ok(visual.imported[1].startsWith(originalBib));
  assert.match(visual.imported[1], /@article\{Riv2024,\s+title=\{Rivers\}/);
  assert.match(visual.imported[1], /@article\{Riv2024a,\s+title=\{River Basins\}/);
  const afterHead = visual.imported[0].indexOf("rivers");
  assert.deepEqual(visual.after, { anchor: afterHead + "rivers".length, head: afterHead, source: "rivers", visible: "rivers" });
  assert.deepEqual(new Set(visual.changeFiles), new Set([visual.paper, visual.bib]));
  assert.deepEqual(visual.undone, [body, originalBib], "one Visual undo restores the paper and its bibliography");
  assert.equal(visual.remainingChanges, 0, "Visual undo removes the import's tracked changes");
  console.log("citations-browser: Visual Zotero import preserved the selection, tracked both files, and undid both together");
  for (const visual of [false, true]) {
    const doi = await evaluate(`bibliographyFrontmatterCheck({ visual: ${visual}, doi: true })`);
    assert.equal(doi.refused, true);
    assert.deepEqual(doi.before, { text: visual ? body : "", bibliography: "" });
    assert.deepEqual(doi.keys, ["rivers", "basins"]);
    assert.match(doi.text, /^---\nbibliography: references\.bib\n---\n/);
    assert.match(doi.bibliography, /@article\{rivers, title=\{Rivers\}, doi=\{10\.1000\/rivers\}\}/);
    assert.match(doi.bibliography, /@article\{basins, title=\{River Basins\}, doi=\{10\.1000\/basins\}\}/);
  }
  console.log("citations-browser: Source and Visual plan both DOI entries before editing");
} finally { socket?.close(); await stopBrowserProcess(browser); server?.close(); removeTemporary(temporary); }
