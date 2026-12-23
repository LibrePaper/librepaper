import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { q2Assets } from "../../tools/q2/assets.mjs";

export async function q2VisualAssets() {
  const assets = await q2Assets();
  let worker = assets.get("/q2-preview-worker.js").toString("utf8");
  if (process.env.LIBREPAPER_Q2_VISUAL === "sustained") {
    worker = worker.replace("await (wasm ? init({ module_or_path: await verifiedBytes(wasm) }) : init());", "self.q2Wasm = await (wasm ? init({ module_or_path: await verifiedBytes(wasm) }) : init());")
      .replace("const result = await render(data.args);", `
        const start = performance.now();
        const result = await render(data.args);
        (self.q2Timings ??= []).push({
          at: performance.timeOrigin + performance.now(),
          renderMs: performance.now() - start,
          wasmBytes: self.q2Wasm.memory.buffer.byteLength,
        });`);
  }
  if (process.env.LIBREPAPER_Q2_VISUAL === "stress") {
    worker = worker.replace("const result = await render(data.args);", `
        if (self.q2Hold) await new Promise(resolve => { self.q2Release = resolve; });
        if (self.q2Fail) { self.q2Fail--; throw Error("test render failure"); }
        const result = await render(data.args);`);
  }
  assets.set("/q2-preview-worker.js", Buffer.from(worker));
  return assets;
}

const project = { "_quarto.yml": 'project:\n  render: ["**/*.md", "**/*.qmd"]\nformat:\n  html:\n    theme: none\n' };
const open = async (page, format, source, testFiles = project, { openTimeout = 8_000, ...options } = {}) => {
  await page.evaluate(({ format, source, testFiles, options }) =>
    window.mountCustomPaper(format, source, "default", { ...options, testFiles }), { format, source, testFiles, options });
  const paper = page.locator(".compiler-visual[aria-readonly=false]");
  await paper.waitFor({ state: "visible", timeout: openTimeout });
  return paper;
};

const read = page => page.evaluate(() => window.currentText());

async function clickText(locator, marker, offset) {
  await locator.scrollIntoViewIfNeeded();
  // WebKit can change the scroll extent as offscreen groups acquire their
  // measured height. Wait until the target is actually inside the viewport.
  await locator.evaluate(async element => {
    for (let i = 0; i < 8; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const rect = element.getBoundingClientRect();
      if (element.contains(document.elementFromPoint(rect.left + 1, rect.top + rect.height / 2))) return;
      element.scrollIntoView({ block: "center" });
    }
  });
  const point = await locator.evaluate((element, { marker, offset }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const at = node.data.indexOf(marker);
      if (at < 0) continue;
      const range = new Range();
      range.setStart(node, at + offset);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    }
    throw Error(`Missing text run ${marker}`);
  }, { marker, offset });
  await locator.page().mouse.click(point.x, point.y);
}

async function edit(page, paper, source, selector, marker, offset) {
  const target = paper.locator(selector).filter({ hasText: marker });
  await clickText(target, marker, offset);
  const at = source.indexOf(marker) + offset;
  assert.equal(await page.evaluate(() => window.editorComponent().activeSelection().head), at, marker);
  await page.keyboard.type("X");
  const next = source.slice(0, at) + "X" + source.slice(at);
  assert.equal(await read(page), next, marker);
  await paper.getByText(marker.slice(0, offset) + "X" + marker.slice(offset), { exact: false }).first().waitFor();
  assert.equal(await page.evaluate(() => window.editorComponent().activeSelection().head), at + 1, marker);
  return next;
}

async function interactions(page) {
  const format = "quarto";
  const fence = "```text\nprobe <- 1\n```";
  let source = [
    "## Élan title", "Plain 😀 words and **outer *inner prose* end**.",
    "A [linked phrase](https://example.org/manual) and $x^2$.",
    "- Listed item\n- Second item",
    "| Key | Value |\n| --- | --- |\n| Named cell | 12 |",
    "Before code.", fence, "After code.",
  ].join("\n\n") + "\n";
  const paper = await open(page, format, source);
  assert.ok(await page.evaluate(() => window.q2WorkerPosts > 0), "real Visual host requested Q2");
  for (const [selector, marker, offset] of [
    ["h2", "Élan title", 2],
    ["p", "words and", 3],
    ["strong em, em strong", "inner prose", 4],
    ["li", "Listed item", 4],
    ["td", "Named cell", 4],
  ]) {
    source = await edit(page, paper, source, selector, marker, offset);
  }
  await paper.getByText("linked phrase", { exact: true }).first().waitFor();
  await paper.locator("math, .math, .katex").first().waitFor();
  source = await editOverlay(page, paper.locator('[data-source-object="code-block"] button'), source, fence, fence.replace("1", "9"));
  const link = "[linked phrase](https://example.org/manual)";
  source = await editOverlay(page, paper.locator('[data-source-object="md-link"] button'), source, link, link.replace("/manual", "/guide"));
  const formula = "$x^2$";
  source = await editOverlay(page, paper.locator('p').filter({ hasText: "linked phrase" })
    .locator('.compiler-source-inline:not([data-source-object]) button'), source, formula, "$x^3$");
  const remoteStart = performance.now();
  await page.evaluate(() => window.remoteInsert("Peer prefix.\n\n", 0));
  source = "Peer prefix.\n\n" + source;
  await paper.getByText("Peer prefix.").waitFor();
  assert.equal(await read(page), source);
  console.log(JSON.stringify({ q2RemoteMainMs: performance.now() - remoteStart }));
}

async function presenceSelectionRace(page) {
  const source = "First paragraph stays unchanged.\n\nTarget paragraph has replace me here.\n";
  const from = source.indexOf("replace me");
  const to = from + "replace me".length;
  const race = async (trigger, description, expectPeerCaret = false) => {
    const paper = await open(page, "quarto", source);
    await page.evaluate(trigger => {
      const visual = document.querySelector(".compiler-visual");
      const walker = document.createTreeWalker(visual, NodeFilter.SHOW_TEXT);
      let start = null, end = null;
      for (let node; (node = walker.nextNode());) {
        const at = node.data.indexOf("replace me");
        if (at < 0) continue;
        start = [node, at]; end = [node, at + "replace me".length]; break;
      }
      if (!start) throw Error("replacement text is absent from the visual DOM");
      visual.focus();
      getSelection().setBaseAndExtent(start[0], start[1], end[0], end[1]);
      if (trigger === "presence") window.injectPeerCursor(0);
      else window.editorComponent().setDiagnostics([]);
    }, trigger);
    if (expectPeerCaret) await paper.locator(".pm-peer-caret").waitFor({ state: "attached" });
    await page.keyboard.type("replacement");
    const expected = source.slice(0, from) + "replacement" + source.slice(to);
    assert.equal(await read(page), expected, `${description} preserves and applies the native replacement selection`);
    assert.equal(await paper.locator("p").first().innerText(), "First paragraph stays unchanged.",
      `${description} does not write into the preceding paragraph`);
  };
  await race("presence", "peer decoration", true);
  await race("diagnostics", "diagnostic update");
}

async function vimKeys(page) {
  const marker = "Alpha 😀 bravo and charlie.";
  const source = marker + "\n";
  const paper = await open(page, "quarto", source, project, { keys: "vim" });
  const status = page.locator(".pm-app-vim-status");
  const head = () => page.evaluate(() => window.editorComponent().activeSelection().head);
  const press = key => page.keyboard.press(key);
  const expectStatus = text => status.filter({ hasText: text }).waitFor();
  const setKeys = keys => page.evaluate(keys => window.editorComponent().$set({ keys }), keys);
  const offset = "Alpha 😀".length;
  await expectStatus("Vim: NORMAL");
  await clickText(paper.locator("p"), marker, offset);
  assert.equal(await head(), offset);

  await press("h");
  assert.equal(await head(), offset - "😀".length);
  await press("l");
  assert.equal(await head(), offset);
  await press("q");
  await expectStatus(/Unsupported Vim command:.*q/);
  assert.equal(await read(page), source);

  await press("i");
  await expectStatus("Vim: INSERT");
  await press("x");
  const inserted = source.slice(0, offset) + "x" + source.slice(offset);
  assert.equal(await read(page), inserted);
  await press("Escape");
  await expectStatus("Vim: NORMAL");
  assert.equal(await head(), offset);
  await press("h");
  assert.equal(await head(), offset - "😀".length);
  assert.equal(await read(page), inserted);

  await press("u");
  await paper.getByText(marker, { exact: true }).waitFor();
  assert.equal(await read(page), source);
  await press("Control+r");
  await paper.getByText(inserted.trimEnd(), { exact: true }).waitFor();
  assert.equal(await read(page), inserted);

  await setKeys("default");
  await status.waitFor({ state: "detached" });
  const shown = inserted.trimEnd();
  await clickText(paper.locator("p"), shown, offset + 1);
  await press("h");
  const plain = inserted.slice(0, offset + 1) + "h" + inserted.slice(offset + 1);
  assert.equal(await read(page), plain);
  await setKeys("vim");
  await expectStatus("Vim: NORMAL");
  await press("h");
  assert.equal(await head(), offset + 1);
  assert.equal(await read(page), plain);
}

// The point before `offset` characters of `marker`, for a real mouse drag.
const textPoint = (locator, marker, offset) => locator.evaluate((element, { marker, offset }) => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const at = node.data.indexOf(marker);
    if (at < 0) continue;
    const range = new Range();
    range.setStart(node, at + offset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
  }
  throw Error(`Missing text run ${marker}`);
}, { marker, offset });

async function clipboardAndDrag(page) {
  const formula = "Let $x$ be here.", second = "Second paragraph here.";
  const source = `${formula}\n\n${second}\n\n- one\n- two\n\nLast words.\n`;
  const paper = await open(page, "quarto", source);
  const settled = async expected => {
    await page.waitForFunction(expected => window.currentText() === expected, expected);
    await paper.and(page.locator("[aria-readonly=false]")).waitFor();
  };
  const undo = async () => { await page.keyboard.press("Control+z"); await settled(source); };
  const paragraph = text => paper.locator("p").filter({ hasText: text });

  // Copy keeps the formula's source, and plain text does not lose it.
  // Select with the mouse: Chromium's Home key stops at the formula.
  const from = await textPoint(paragraph("be here."), "Let", 0);
  const to = await textPoint(paragraph("be here."), "be here.", 8);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), formula);
  await clickText(paragraph(second), second, 7);
  await page.keyboard.press("Control+v");
  let at = source.indexOf(second) + 7;
  await settled(source.slice(0, at) + formula + source.slice(at));
  await undo();

  // A trailing newline, and lines pasted into a list item.
  await page.evaluate(() => navigator.clipboard.writeText(" and\nmore\n"));
  await clickText(paper.locator("li").first(), "one", 3);
  await page.keyboard.press("Control+v");
  await settled(source.replace("- one", "- one and more"));
  await undo();

  // Dragging selected text moves it as one undoable change.
  await clickText(paragraph(second), second, 0);
  for (let i = 0; i < "Second ".length; i++) await page.keyboard.press("Shift+ArrowRight");
  const start = await textPoint(paragraph(second), second, 3);
  const end = await textPoint(paragraph("Last words."), "Last words.", 5);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // Chromium starts a drag only after a first small movement.
  await page.mouse.move(start.x + 12, start.y, { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  at = source.indexOf("Last words.") + 5;
  await settled((source.slice(0, at) + "Second " + source.slice(at)).replace(second, "paragraph here."));
  await undo();

  // Vim "dd" removes a verified block with its separator.
  await page.evaluate(() => window.editorComponent().$set({ keys: "vim" }));
  await page.locator(".pm-app-vim-status").filter({ hasText: "Vim: NORMAL" }).waitFor();
  await clickText(paragraph(second), second, 3);
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  await settled(source.replace(`${second}\n\n`, ""));
  await page.keyboard.press("u");
  await settled(source);
}

async function editOverlay(page, pencil, source, before, after) {
  await pencil.click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  assert.equal(await dialog.locator("textarea").inputValue(), before);
  await dialog.locator("textarea").fill(after);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
  const expected = source.replace(before, after);
  assert.equal(await read(page), expected);
  return expected;
}

async function tutorialFigureAndInclude(page) {
  const figure = '![The LibrePaper icon](librepaper-icon.png){#fig-librepaper fig-alt="The LibrePaper icon"}';
  const alternateFigure = '![The alternate icon](librepaper-icon.png){#fig-other fig-alt="The alternate icon"}';
  const include = "{{< include sections/rendering.qmd >}}";
  const rendering = await readFile(new URL("../../../docs/examples/tutorial-quarto/sections/rendering.qmd", import.meta.url), "utf8");
  const alternateRendering = rendering.replace("Where rendering happens", "Where rendering happens after the include edit");
  let source = [
    "---\ntitle: \"Learn LibrePaper with Quarto\"\nformat: html\n---",
    figure,
    alternateFigure,
    "Welcome to LibrePaper. Keep this main-file sentence unchanged.",
    "The icon in @fig-librepaper is a relative project asset.",
    include,
    "The main file continues after the included section.",
  ].join("\n\n") + "\n";
  const onePixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHsQAAAAASUVORK5CYII=";
  const imageDigest = createHash("sha256").update(Buffer.from(onePixel, "base64")).digest("hex");
  const files = {
    ...project,
    "sections/rendering.qmd": rendering,
    "sections/rendering-edited.qmd": alternateRendering,
    "references.bib": "@article{unused, title={Untouched reference}, year={2024}}\n",
  };
  const paper = await open(page, "quarto", source, files, {
    testAssets: { "librepaper-icon.png": { base64: onePixel, digest: imageDigest } },
  });
  await paper.locator('img[alt="The LibrePaper icon"]:not(.ProseMirror-separator)').waitFor();
  await paper.getByText("Where rendering happens", { exact: true }).waitFor();
  await paper.locator("p").filter({ hasText: /The icon in Figure\s+1/ }).waitFor();

  const otherPaths = ["_quarto.yml", "sections/rendering.qmd", "sections/rendering-edited.qmd", "references.bib"];
  const otherIds = await page.evaluate(paths => paths.map(path => window.testFileId(path)), otherPaths);
  assert.ok(otherIds.every(Boolean), "tutorial project files are present in the session");
  const untouched = await page.evaluate(ids => ids.map(id => window.fileText(id)), otherIds);

  source = await editOverlay(page, paper.locator('[data-source-object="md-xref"] button'), source,
    "@fig-librepaper", "@fig-other");
  await paper.locator("p").filter({ hasText: /The icon in Figure\s+2/ }).waitFor();
  assert.deepEqual(await page.evaluate(ids => ids.map(id => window.fileText(id)), otherIds), untouched,
    "editing the cross-reference pencil only changes the main file");

  const editedInclude = "{{< include sections/rendering-edited.qmd >}}";
  source = await editOverlay(page, paper.locator('[data-source-object="q2-include"] button'), source,
    include, editedInclude);
  assert.equal(await read(page), source);
  await paper.getByText("Where rendering happens after the include edit", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(ids => ids.map(id => window.fileText(id)), otherIds), untouched,
    "editing the include pencil changes only the main include directive");

  await paper.getByText("Where rendering happens after the include edit", { exact: true }).click();
  await page.keyboard.type("X");
  assert.equal(await read(page), source, "included body is not directly editable");
  assert.deepEqual(await page.evaluate(ids => ids.map(id => window.fileText(id)), otherIds), untouched,
    "typing in included output does not write any project file");
}

async function quartoPreambleHost(page) {
  const preamble = '---\ntitle: "Old title"\nformat: html\n---';
  const body = "Body stays exactly as authored.\n\nSecond paragraph.\n";
  let source = preamble + "\n\n" + body;
  const paper = await open(page, "quarto", source);
  await paper.getByRole("heading", { name: "Old title", exact: true }).waitFor();

  const hostPencil = page.locator('[data-source-object="preamble"] button');
  assert.equal(await paper.locator('[data-source-object="preamble"] button').count(), 0,
    "the YAML pencil is hosted outside the ProseMirror page");
  assert.equal(await hostPencil.count(), 1, "YAML front matter has one host pencil");
  const nextPreamble = '---\ntitle: "New title"\nformat: html\neditor: visual\n---';
  source = await editOverlay(page, hostPencil, source, preamble, nextPreamble);
  assert.equal(await read(page), nextPreamble + "\n\n" + body,
    "editing YAML preserves the body bytes exactly");
  await paper.getByRole("heading", { name: "New title", exact: true }).waitFor();

  const noYaml = await open(page, "quarto", "Body without YAML.\n");
  assert.equal(await noYaml.locator('[data-source-object="preamble"] button').count(), 0,
    "a document without YAML has no ProseMirror preamble pencil");
  assert.equal(await page.locator('[data-source-object="preamble"] button').count(), 0,
    "a document without YAML has no host preamble pencil");
}

async function preambleOverlaySizing(page) {
  const originalViewport = page.viewportSize();
  const comments = Array.from({ length: 28 }, (_, index) =>
    `# This deliberately long YAML comment line ${index + 1} keeps the preamble wide.`).join("\n");
  const longPreamble = `---\ntitle: "Wide overlay fixture"\n${comments}\nformat: html\n---`;
  const body = "Body for the overlay sizing fixture.\n";
  try {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, "quarto", longPreamble + "\n\n" + body);
    const pencil = page.locator('[data-source-object="preamble"] button');
    await pencil.click();
    const dialog = page.locator("dialog.pmv2-source-overlay[open]");
    const textarea = dialog.locator("textarea");
    const box = await textarea.boundingBox();
    assert.ok(box && box.width > 950 && box.height > 500,
      `wide YAML overlay is too small: ${JSON.stringify(box)}`);
    const actionBoxes = await dialog.locator("button:not([hidden])").evaluateAll(buttons => buttons.map(button => {
      const rect = button.getBoundingClientRect();
      return { bottom: rect.bottom, visible: rect.width > 0 && rect.height > 0 };
    }));
    assert.ok(actionBoxes.length > 0 && actionBoxes.every(({ bottom, visible }) => visible && bottom <= 1000),
      "wide YAML overlay actions remain in the viewport");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    await page.setViewportSize({ width: 390, height: 844 });
    await pencil.click();
    await dialog.waitFor({ state: "visible" });
    const mobileBox = await textarea.boundingBox();
    assert.ok(mobileBox && mobileBox.x >= 0 && mobileBox.x + mobileBox.width <= 390 &&
      mobileBox.y + mobileBox.height <= 844,
      "YAML overlay fits the mobile viewport");
    const mobileAction = await dialog.locator('[data-pmv2-object="apply"]').boundingBox();
    assert.ok(mobileAction && mobileAction.y + mobileAction.height <= 844);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    const shortPreamble = '---\ntitle: "Short overlay fixture"\n---';
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, "quarto", shortPreamble + "\n\n" + body);
    await pencil.click();
    await dialog.waitFor({ state: "visible" });
    const shortBox = await textarea.boundingBox();
    assert.ok(shortBox && shortBox.height < 250, `short YAML overlay is not compact: ${JSON.stringify(shortBox)}`);
    await page.keyboard.press("Escape");
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
}

async function sourceFallback(page) {
  const source = "## Fallback fixture\n\nPlain stable prose.\n\n**outer *inner prose***\n";
  const before = await page.evaluate(() => window.q2WorkerPosts);
  await page.evaluate(({ source, testFiles }) =>
    window.mountCustomPaper("quarto", source, "default", { testFiles }), { source, testFiles: project });
  const sourceEditor = page.locator(".cm-content[contenteditable=true]");
  const warning = page.getByRole("status").filter({ hasText: "Visual mode is unavailable for this Quarto document." });
  await sourceEditor.waitFor({ state: "visible" });
  await warning.waitFor({ state: "visible" });
  assert.ok(await page.evaluate(before => window.q2WorkerPosts > before, before), "Q2 tried the unsupported input");
  assert.equal(await read(page), source, "switching to Source preserves every source byte");

  const attempted = await page.evaluate(() => window.q2WorkerPosts);
  const line = sourceEditor.locator(".cm-line").filter({ hasText: "Plain stable prose." });
  await clickText(line, "Plain stable prose.", 5);
  await page.keyboard.type("X");
  assert.equal(await read(page), source.replace("Plain stable", "PlainX stable"));
  assert.ok(await warning.isVisible(), "the warning stays visible while editing in Source");
  assert.equal(await page.locator(".pmv2-content").count(), 0, "editing does not remount Visual");
  assert.equal(await page.evaluate(() => window.q2WorkerPosts), attempted, "editing in Source does not retry Visual");
}

async function htmlTargetAndKnitr(page) {
  const fence = [
    "```{r fig.height=15, fig.width=15}",
    'cat(paste0("EXECUTION_", "SENTINEL"))',
    "```",
  ].join("\n");
  let source = [
    "---\nformat: typst\n---",
    "## Compatibilité",
    "Avant 😀 le bloc.",
    fence,
    "Après 🐈 le bloc.",
  ].join("\n\n") + "\n";
  const paper = await open(page, "quarto", source);
  await paper.locator("h2").getByText("Compatibilité", { exact: true }).waitFor();
  const codeBlock = paper.locator('[data-source-object="code-block"]');
  await codeBlock.locator("button").waitFor();
  assert.match(await paper.locator("pre code").innerText(), /EXECUTION_/);
  assert.doesNotMatch(await paper.innerText(), /#\|/);
  assert.equal(await paper.getByText("EXECUTION_SENTINEL", { exact: false }).count(), 0);
  await codeBlock.locator("button").click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  assert.equal(await dialog.locator("textarea").inputValue(), fence);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  source = await edit(page, paper, source, "p", "Avant 😀 le bloc.", "Avant 😀 le".length);
  source = await edit(page, paper, source, "p", "Après 🐈 le bloc.", "Après 🐈 le".length);

  const rerender = await page.evaluate(async ({ source, project }) => {
    const main = "compat.qmd";
    const result = await window.compilerPage({ main, texts: { ...project, [main]: source } }, "", {
      project: "q2-html-target-rerender",
    });
    const html = new DOMParser().parseFromString(result?.html ?? "", "text/html");
    return {
      mapped: Boolean(result?.map),
      heading: html.querySelector("h2")?.textContent,
      editedBefore: html.body.textContent.includes("Avant 😀 leX bloc."),
      editedAfter: html.body.textContent.includes("Après 🐈 leX bloc."),
      code: [...html.querySelectorAll("pre code")].some(node => node.textContent.includes("EXECUTION_")),
      executed: html.body.textContent.includes("EXECUTION_SENTINEL"),
    };
  }, { source, project });
  assert.deepEqual(rerender, {
    mapped: true, heading: "Compatibilité",
    editedBefore: true, editedAfter: true, code: true, executed: false,
  });
  assert.equal(await read(page), source);
}

async function codeCellClickAndScroll(page) {
  const fence = "```{r}\nprobe <- 1\n```";
  const filler = Array.from({ length: 60 }, (_, i) => `Filler paragraph number ${i}.`).join("\n\n");
  const source = `Early paragraph here.\n\n${filler}\n\nBefore code.\n\n${fence}\n\nAfter code.\n\n${filler}\n`;
  const paper = await open(page, "quarto", source);
  await clickText(paper.locator("p").filter({ hasText: "Early paragraph" }), "Early", 2);
  const pre = paper.locator("pre[data-code-jump]");
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  await pre.evaluate(element => element.scrollIntoView({ block: "center" }));
  const top = () => pre.evaluate(element => element.getBoundingClientRect().top);

  // Selecting code by dragging does not open the dialog.
  const from = await textPoint(pre, "probe", 0), to = await textPoint(pre, "probe", 5);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  assert.equal(await dialog.count(), 0);

  const before = await top();
  await clickText(pre, "probe", 2);
  assert.equal(await dialog.locator("textarea").inputValue(), fence);
  await dialog.locator('[data-pmv2-object="cancel"]').click();
  await dialog.waitFor({ state: "hidden" });
  assert.ok(Math.abs(await top() - before) < 5, "Cancel keeps the page in place");

  await paper.locator('[data-source-object="code-block"] button').click();
  await dialog.locator("textarea").fill(fence.replace("1", "9"));
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await paper.getByText("probe <- 9").waitFor();
  await paper.and(page.locator("[aria-readonly=false]")).waitFor();
  assert.ok(Math.abs(await top() - before) < 5, "Apply keeps the page in place");
  assert.equal(await read(page), source.replace("probe <- 1", "probe <- 9"));
}

async function htmlLines(page) {
  const source = "<!doctype html>\n<html><body>\n<main>\n  <h1>Walk</h1>\n  <p>Old town.</p>\n  <ul>\n    <li>Mill</li>\n    <li>Bridge</li>\n  </ul>\n</main>\n</body></html>\n";
  const paper = await open(page, "html", source);
  const settled = async (selector, text) => {
    await paper.locator(selector).filter({ hasText: text }).waitFor();
    await paper.and(page.locator("[aria-readonly=false]")).waitFor();
  };
  await clickText(paper.locator("li").filter({ hasText: "Bridge" }), "Bridge", 3);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("River", { delay: 30 });
  await settled("li", "River");
  await clickText(paper.locator("p").filter({ hasText: "Old town" }), "Old town", 3);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("New town.", { delay: 30 });
  await settled("p", "New town.");
  const typed = source.replace("<li>Bridge</li>", "<li>Bridge</li>\n    <li>River</li>")
    .replace("<p>Old town.</p>", "<p>Old town.</p>\n  <p>New town.</p>");
  await page.waitForFunction(text => window.currentText() === text, typed).catch(() => {});
  assert.equal(await read(page), typed);
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  const joined = typed.replace("Old town.</p>\n  <p>New", "Old town.New");
  await page.waitForFunction(text => window.currentText() === text, joined).catch(() => {});
  assert.equal(await read(page), joined);
}

async function includedAndSaved(page) {
  const chapterPath = "_chapter.qmd";
  const chapter = "Included chapter prose.\n";
  let source = [
    "---\nbibliography: refs.bib\n---",
    "## Native bibliography",
    "The result agrees with [@smith2020].",
    "![Paper figure](figure.png){#fig-paper}",
    "Reference to @fig-paper.",
    "{{< include _chapter.qmd >}}",
    "```{r}\n#| label: example-cell\ncat(42)\n```",
  ].join("\n\n") + "\n";
  const files = { ...project, [chapterPath]: chapter, "refs.bib":
    "@article{smith2020, author={Jane Smith}, title={Relevant study}, journal={Journal}, year={2020}}",
  };
  const saved = { version: 1, path: "paper.qmd", cells: [
    { label: "example-cell", fingerprint: "previous-run", html: "<pre>Saved result sentinel</pre>" },
  ] };
  await page.evaluate(record => window.saveQuartoResults("paper.qmd", record), saved);
  assert.deepEqual(await page.evaluate(() => window.readQuartoResults("paper.qmd")), saved);
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHsQAAAAASUVORK5CYII=";
  const digest = createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
  const paper = await open(page, "quarto", source, files, {
    savedQuarto: true, testAssets: { "figure.png": { base64, digest } },
  });
  await paper.getByText("Included chapter prose.", { exact: true }).waitFor();
  await paper.locator("figcaption").getByText("Paper figure", { exact: true }).waitFor();
  await paper.locator('img[alt="Paper figure"]:not(.ProseMirror-separator)').waitFor();
  await paper.getByText(/Smith.*2020/).first().waitFor();
  await paper.locator("p").filter({ hasText: /Reference to\s+Figure\s+1/ }).waitFor();

  const chapterId = await page.evaluate(path => window.testFileId(path), chapterPath);
  assert.ok(chapterId, "included chapter has its own collaborative file");
  assert.equal(await page.evaluate(file => window.fileText(file), chapterId), chapter);
  const remoteStart = performance.now();
  await page.evaluate(file => window.remoteInsert("Peer ", 0, file), chapterId);
  await paper.getByText("Peer Included chapter prose.", { exact: true }).waitFor();
  assert.equal(await read(page), source, "remote include changes do not write the main document");
  assert.equal(await page.evaluate(file => window.fileText(file), chapterId), "Peer " + chapter);
  console.log(JSON.stringify({ q2RemoteIncludeMs: performance.now() - remoteStart }));

  await paper.getByText("Saved result sentinel", { exact: true }).waitFor();
  assert.equal(await read(page), source);
  const citation = paper.locator('[data-source-object="md-citation"] button');
  await editOverlay(page, citation, source, "[@smith2020]", "[@smith2020, p. 12]");
}

async function tutorialChunkPencils(page) {
  const tutorialUrl = new URL("../../../docs/examples/tutorial-quarto/librepaper.qmd", import.meta.url);
  const chapterUrl = new URL("../../../docs/examples/tutorial-quarto/sections/rendering.qmd", import.meta.url);
  const bibUrl = new URL("../../../docs/examples/tutorial-quarto/references.bib", import.meta.url);
  const sourceFile = await readFile(tutorialUrl, "utf8");
  const chapter = await readFile(chapterUrl, "utf8");
  const bibliography = await readFile(bibUrl, "utf8");
  const hiddenChunk = [
    "```{r}",
    "#| label: hidden-check",
    "#| echo: false",
    "cat(\"hidden result\")",
    "```",
  ].join("\n");
  const pythonChunk = [
    "```{python}",
    "#| label: python-check",
    "print(\"python result\")",
    "```",
  ].join("\n");
  let source = sourceFile;
  const files = {
    ...project,
    "sections/rendering.qmd": chapter,
    "references.bib": bibliography,
  };
  const saved = { version: 1, path: "paper.qmd", cells: [
    { label: "hidden-check", fingerprint: "hidden-run", html: "<p>Hidden saved result</p>" },
    { label: "python-check", fingerprint: "python-run", html: "<p>Python saved result</p>" },
  ] };
  const onePixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHsQAAAAASUVORK5CYII=";
  const imageDigest = createHash("sha256").update(Buffer.from(onePixel, "base64")).digest("hex");
  let paper = await open(page, "quarto", source, files, {
    testAssets: { "librepaper-icon.png": { base64: onePixel, digest: imageDigest } },
  });
  await paper.locator('img[alt="The LibrePaper icon"]:not(.ProseMirror-separator)').waitFor();
  await paper.getByText("Where rendering happens", { exact: true }).waitFor();

  let chunks = paper.locator('[data-source-object="code-block"] button');
  assert.equal(await chunks.count(), 1, "tutorial has the original R chunk pencil");
  const originalChunk = [
    "```{r}",
    "values <- c(2, 4, 6, 8)",
    "data.frame(statistic = c(\"Mean\", \"Sample size\"),",
    "           value = c(mean(values), length(values)))",
    "```",
  ].join("\n");
  const changedChunk = originalChunk.replace("c(2, 4, 6, 8)", "c(10, 20, 30, 40)");
  source = await editOverlay(page, chunks.nth(0), source, originalChunk, changedChunk);
  assert.equal(await read(page), source, "editing the tutorial R chunk preserves the exact full source");
  source = `${source.trimEnd()}\n\n${hiddenChunk}\n\n${pythonChunk}\n`;

  await page.evaluate(record => window.saveQuartoResults("paper.qmd", record), saved);
  paper = await open(page, "quarto", source, files, {
    savedQuarto: true,
    testAssets: { "librepaper-icon.png": { base64: onePixel, digest: imageDigest } },
  });
  await paper.locator('img[alt="The LibrePaper icon"]:not(.ProseMirror-separator)').waitFor();
  await paper.getByText("Where rendering happens", { exact: true }).waitFor();
  await paper.getByText("Hidden saved result", { exact: true }).waitFor();
  await paper.getByText("Python saved result", { exact: true }).waitFor();
  assert.equal(await paper.locator("pre code").filter({ hasText: 'cat(\"hidden result\")' }).count(), 0,
    "echo:false hides the hidden chunk source from rendered Visual");
  chunks = paper.locator('[data-source-object="code-block"] button');
  assert.equal(await chunks.count(), 3, "saved tutorial still has all three chunk pencils");
  for (const [index, target] of [
    [0, paper.locator("pre").filter({ hasText: "values <- c(" }).first()],
    [1, paper.getByText("The code changed after this output was made.", { exact: true }).first()],
    [2, paper.locator("pre").filter({ hasText: "python result" }).first()],
  ]) {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const pencil = await chunks.nth(index).boundingBox();
    const details = JSON.stringify({ index, box, pencil });
    assert.ok(pencil.x >= 0 && pencil.x + pencil.width <= box.x + 1, "pencil belongs in the margin " + details);
    assert.ok(pencil.y + pencil.height >= box.y && pencil.y < box.y + 32, "pencil beside the first line " + details);
  }

  const changedHidden = hiddenChunk.replace("hidden result", "hidden result changed");
  source = await editOverlay(page, chunks.nth(1), source, hiddenChunk, changedHidden);
  assert.equal(await read(page), source, "editing echo:false uses the complete chunk source");

  const changedPython = pythonChunk.replace("python result", "python result changed");
  source = await editOverlay(page, chunks.nth(2), source, pythonChunk, changedPython);
  assert.equal(await read(page), source, "editing a plain Python label uses the complete chunk source");
  assert.equal(await page.evaluate(() => window.fileText(window.testFileId("paper.qmd"))), source,
    "all chunk edits stay in the tutorial source file");
}

async function adjacentExecutableChunkPencils(page) {
  const rChunk = [
    "```{r}",
    "value <- 1",
    "```",
  ].join("\n");
  let source = `${rChunk}\n\n${rChunk}\n`;
  let paper = await open(page, "quarto", source);
  let pencils = paper.locator('[data-source-object="code-block"] button');
  assert.equal(await pencils.count(), 2, "two adjacent R chunks each have a pencil");

  const secondChunk = [
    "```{r}",
    "value <- 2",
    "```",
  ].join("\n");
  await pencils.nth(1).click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  assert.equal(await dialog.locator("textarea").inputValue(), rChunk);
  await dialog.locator("textarea").fill(secondChunk);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await read(page), `${rChunk}\n\n${secondChunk}\n`,
    "only the second identical chunk changes and the trailing newline survives");

  const before = "Literal paragraph before the executable chunks.";
  const after = "Literal paragraph after the executable chunks.";
  const pythonChunk = [
    "```{python}",
    "value = 1",
    "```",
  ].join("\n");
  const rBetween = [
    "```{r}",
    "value <- 3",
    "```",
  ].join("\n");
  source = `${before}\n\n${rBetween}\n\n${pythonChunk}\n\n${after}\n`;
  paper = await open(page, "quarto", source);
  await paper.getByText(before, { exact: true }).waitFor();
  await paper.getByText(after, { exact: true }).waitFor();
  pencils = paper.locator('[data-source-object="code-block"] button');
  assert.equal(await pencils.count(), 2, "adjacent R and Python fences each have a pencil");
  const changedR = rBetween.replace("value <- 3", "value <- 30");
  source = await editOverlay(page, pencils.nth(0), source, rBetween, changedR);
  assert.equal(await read(page), source, "R overlay preserves the literal paragraphs and exact source");
  const changedPython = pythonChunk.replace("value = 1", "value = 10");
  source = await editOverlay(page, pencils.nth(1), source, pythonChunk, changedPython);
  assert.equal(await read(page), source, "Python overlay preserves the literal paragraphs and exact source");
  assert.ok(source.startsWith(`${before}\n\n`) && source.endsWith(`${after}\n`),
    "both literal paragraphs remain byte-exact around the fences");
}

async function artifact(page) {
  const published = [];
  const paired = await page.evaluate(async () => {
    const project = "q2-concurrent-browser";
    const tree = { main: "paired.qmd", texts: { "paired.qmd": "Simultaneous Visual and Preview marker.\n" } };
    const before = window.q2WorkerPosts;
    const start = performance.now();
    const [preview, visual] = await Promise.all([
      window.q2Draft(project, tree, { preview: true }),
      window.compilerPage(tree, "", { project }),
    ]);
    return { requests: window.q2WorkerPosts - before, preview: preview?.includes("Simultaneous Visual and Preview marker"),
      visual: Boolean(visual?.map && visual.html.includes("Simultaneous Visual and Preview marker")),
      coldMs: performance.now() - start };
  });
  const { coldMs, ...sharing } = paired;
  assert.deepEqual(sharing, { requests: 1, preview: true, visual: true });
  await page.route("**/api/documents/q2-cache/render-cache?*", async route => {
    if (route.request().method() === "PUT") {
      published.push({ at: performance.now(), body: route.request().postData() });
      await route.fulfill({ status: 204 });
    } else await route.fulfill({ status: 404 });
  });
  const publishStart = performance.now();
  const report = await page.evaluate(async () => {
    const source = "## Reopen fixture\n\nExact cached prose.\n";
    const tree = { main: "paper.qmd", texts: { "paper.qmd": source } };
    const scope = { id: "q2-browser-cache", slug: "q2-cache", canShare: () => true };
    const disposeFirst = window.installArtifactScope(scope);
    const first = await window.compilerPage(tree, "", { background: true });
    disposeFirst();
    const before = window.q2WorkerPosts;
    const disposeSecond = window.installArtifactScope(scope);
    try {
      const reopenStart = performance.now();
      const restored = await window.compilerPage(tree);
      const cachedReopenMs = performance.now() - reopenStart;
      const cacheRequests = window.q2WorkerPosts - before;
      const changed = await window.compilerPage({ ...tree, texts: { "paper.qmd": source.replace("Exact", "New") } });
      return {
        saved: Boolean(first?.html && first?.map),
        restored: Boolean(restored?.html === first?.html && restored?.map),
        cacheRequests,
        refreshed: changed?.html?.includes("New cached prose"),
        cachedReopenMs,
      };
    } finally { disposeSecond(); }
  });
  const { cachedReopenMs, ...cache } = report;
  assert.deepEqual(cache, { saved: true, restored: true, cacheRequests: 0, refreshed: true });
  assert.equal(published.length, 1);
  assert.match(published[0].body, /Exact cached prose/);
  assert.doesNotMatch(published[0].body, /"snapshot":|"runs":/);
  console.log(JSON.stringify({ q2Artifacts: { coldPairedMs: coldMs, cachedReopenMs, publicationMs: published[0].at - publishStart } }));

  const privateRender = await page.evaluate(async () => {
    const dispose = window.installArtifactScope({ id: "q2-private", slug: "q2-cache", canShare: () => true });
    try {
      const main = "paper.qmd";
      const texts = { [main]: "Private result fixture.\n\n```{r}\n#| label: private-cell\ncat(42)\n```\n" };
      const quartoResults = { version: 1, path: main, cells: [
        { label: "private-cell", fingerprint: "previous-run", html: "<pre>Private result sentinel</pre>" },
      ] };
      const page = await window.compilerPage({ main, texts, quartoResults }, "", { background: true });
      return Boolean(page?.html.includes("Private result sentinel"));
    } finally { dispose(); }
  });
  assert.equal(privateRender, true);
  assert.equal(published.length, 1, "the saved-results background render did not publish HTML");
  await page.unroute("**/api/documents/q2-cache/render-cache?*");

  await page.route("**/api/documents/q2-peer/render-cache?*", route =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<p>Peer Preview marker</p>" }));
  const peer = await page.evaluate(async () => {
    const dispose = window.installArtifactScope({ id: "q2-peer-local", slug: "q2-peer", canShare: () => false });
    try {
      const tree = { main: "peer.qmd", texts: { "peer.qmd": "Local provenance marker.\n" } };
      const read = await window.compilerPage(tree, "", { preview: true });
      const editable = await window.compilerPage(tree);
      return {
        sharedPreview: read?.shared && read?.html.includes("Peer Preview marker") && !read?.map,
        localEditable: Boolean(editable?.html.includes("Local provenance marker") && editable?.map && !editable.shared),
      };
    } finally { dispose(); }
  });
  assert.deepEqual(peer, { sharedPreview: true, localEditable: true });
  await page.unroute("**/api/documents/q2-peer/render-cache?*");
}

const quantiles = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return { count: sorted.length, median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.ceil(sorted.length * 0.95) - 1] };
};

async function benchmark(page) {
  const samples = Number(process.env.LIBREPAPER_Q2_SAMPLES || 100);
  assert.ok(Number.isSafeInteger(samples) && samples >= 1);
  const format = "quarto";
  for (const bytes of [10_000, 50_000]) {
    let source = "# Warm timing\n\nEditable target.\n\n";
    for (let i = 0; source.length < bytes; i++) source += `Paragraph ${i}. Ordinary prose with **emphasis** and a second sentence.\n\n`;
    const start = performance.now();
    const paper = await open(page, format, source);
    const visualOpenMs = performance.now() - start;
    await clickText(paper.getByText("Editable target.", { exact: true }), "Editable target.", 4);
    await page.evaluate(() => {
      window.q2LocalInput = [];
      document.querySelector(".compiler-visual").addEventListener("keydown", event => {
        if (event.key !== "x") return;
        const start = performance.now();
        requestAnimationFrame(() => window.q2LocalInput.push(performance.now() - start));
      }, { capture: true });
    });
    const at = source.indexOf("Editable target.") + 4;
    for (let i = 0; i < samples; i++) {
      await page.keyboard.type("x");
      const expected = source.slice(0, at) + "x".repeat(i + 1) + source.slice(at);
      assert.equal(await read(page), expected);
      assert.equal(await page.evaluate(() => window.editorComponent().activeSelection().head), at + i + 1);
    }
    await page.waitForFunction(count => window.q2LocalInput.length === count, samples);
    const typing = await page.evaluate(() => window.q2LocalInput);
    assert.equal(typing.length, samples);
    await page.evaluate(() => window.switchSource(false));
    const compile = await page.evaluate(async ({ source, samples, project }) => {
      const main = "bench.qmd";
      const warm = [];
      let first;
      for (let i = 0; i <= samples; i++) {
        const marker = `Compile run ${i}.`;
        const start = performance.now();
        const result = await window.compilerPage({ main, texts: { ...project, [main]: source + "\n" + marker + "\n" } });
        const elapsed = performance.now() - start;
        if (!result?.map || !result.html.includes(marker)) throw Error("Missing or stale compiler result");
        if (i) warm.push(elapsed);
        else first = elapsed;
      }
      return { first, warm, pageHeapBytes: performance.memory?.usedJSHeapSize ?? null };
    }, { source, samples, project });
    console.log(JSON.stringify({ q2Visual: { format, bytes: source.length, visualOpenMs,
      keydownToFrameMs: quantiles(typing), firstCompilerPageMs: compile.first,
      warmCompilerPageMs: quantiles(compile.warm), pageHeapBytes: compile.pageHeapBytes } }));
  }
}

// Quarto draws a dash and its spaces as one unit. LaTeX and Typst map each
// dash, so this projection is written out by hand as theirs would be.
async function glyphDeletion(page) {
  const result = await page.evaluate(() => {
    const host = document.createElement("main");
    document.body.append(host);
    let source = "A---x---B\n", locked;
    const pane = window.surface(host, {
      source, format: "latex",
      onEdit({ from, to, insert }) { source = source.slice(0, from) + insert + source.slice(to); return true; },
      onSelfLock(offset) { locked = offset; },
    });
    const doc = new DOMParser().parseFromString("<p>A\u2014x\u2014B</p>", "text/html");
    const file = "main.tex";
    const literal = (start, from) => ({ start, end: start + 1, file, from, to: from + 1, origin: "literal", editable: true });
    const dash = (start, from) => {
      const range = { file, from, to: from + 3 };
      return { start, end: start + 1, ...range, origin: "transformed", editable: false, jump: range,
        glyphEdit: { ...range, insert: "", expected: "---", rendered: "\u2014" } };
    };
    pane.reconcile(doc, new Map([[doc.querySelector("p").firstChild,
      [literal(0, 0), dash(1, 1), literal(2, 4), dash(3, 5), literal(4, 8)]]]), { main: file, active: file, texts: { [file]: source } });
    const inserted = pane.edit(1, 1, "word");
    pane.selectSource(source.indexOf("B"));
    const event = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    pane.view.someProp("handleKeyDown", handle => handle(pane.view, event));
    pane.view.destroy();
    host.remove();
    return { inserted, source, locked };
  });
  // The dash before the caret goes, not the equal one now at its old offset.
  assert.deepEqual(result, { inserted: true, source: "wordA---xB\n", locked: "wordA---x".length });
}
async function stress(page, exercise) {
  const title = "Stress heading";
  const paragraph = "Editable target.";
  const marker = "Unchanged tail.";
  const original = `## ${title}\n\n${paragraph}\n\n${marker}\n`;
  const paper = await open(page, "quarto", original);
  const worker = page.workers().find(candidate => new URL(candidate.url()).pathname === "/q2-preview-worker.js");
  assert.ok(worker, "resident Q2 worker");
  const verify = async (source, caret, phase) => {
    assert.equal(await read(page), source, phase);
    assert.deepEqual(await page.evaluate(() => {
      const selection = window.editorComponent().activeSelection();
      return selection && { anchor: selection.anchor, head: selection.head };
    }), { anchor: caret, head: caret }, phase);
    assert.equal(await page.locator(".pmv2-content:not(.compiler-visual)").count(), 0, phase);
  };
  const release = () => worker.evaluate(() => {
    self.q2Hold = false;
    self.q2Release?.();
    self.q2Release = null;
  });
  const waitPending = async () => {
    const deadline = performance.now() + 8_000;
    while (performance.now() < deadline) {
      if (await worker.evaluate(() => Boolean(self.q2Release))) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail("Q2 worker did not receive a render request");
  };
  const offset = 4;
  const titleAt = original.indexOf(title) + offset;
  const paragraphAt = original.indexOf(paragraph) + offset;
  const relevel = () => page.evaluate(() => window.editorComponent().editCommand("heading-3"));
  const changed = "#" + original;
  const splice = (source, at, text) => source.slice(0, at) + text + source.slice(at);

  try {
    await worker.evaluate(() => { self.q2Hold = true; });
    if (exercise === "heading") {
      await clickText(paper.locator("h2"), title, offset);
      assert.equal(await relevel(), true);
      const burst = "quick";
      await page.keyboard.type(burst);
      await waitPending();
      const editedTitle = splice(title, offset, burst);
      const expected = splice(changed, titleAt + 1, burst);
      assert.equal(await read(page), expected, "typing immediately after relevel");
      const peer = "Peer paragraph.";
      const suffix = "\n" + peer + "\n";
      await page.evaluate(({ text, offset }) => window.remoteInsert(text, offset),
        { text: suffix, offset: expected.length });
      await release();
      await paper.locator("p").getByText(peer, { exact: true }).waitFor();
      await paper.locator("h3").getByText(editedTitle, { exact: true }).waitFor();
      await verify(expected + suffix, titleAt + 1 + burst.length, "reconciled heading typing");
    } else if (exercise === "history") {
      await clickText(paper.locator("h2"), title, offset);
      assert.equal(await relevel(), true);
      await waitPending();
      await page.keyboard.press("ControlOrMeta+z");
      assert.equal(await read(page), original, "undo while structural compilation is pending");
      await page.keyboard.press("ControlOrMeta+Shift+z");
      assert.equal(await read(page), changed, "redo before the undo reconciles");
      await release();
      await paper.locator("h3").getByText(title, { exact: true }).waitFor();
      await verify(changed, titleAt + 1, "reconciled undo and redo");
    } else if (exercise === "locked-input") {
      const rejected = page.getByText("This edit wasn’t applied", { exact: false });
      // A peer edit inside the caret's own run forces a lock.
      const lockWith = async (text, at) => {
        await worker.evaluate(() => { self.q2Hold = true; });
        await page.evaluate(({ text, at }) => window.remoteInsert(text, at), { text, at });
        await waitPending();
      };
      await clickText(paper.getByText(paragraph, { exact: true }), paragraph, offset);
      // Before the caret, so its old source offset is no longer valid.
      await lockWith("peer", paragraphAt - 2);
      await page.keyboard.type("teh");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("he");
      // A second peer edit while locked moves the queue instead of dropping it.
      const prefix = "Peer prefix.\n\n";
      await page.evaluate(text => window.remoteInsert(text, 0), prefix);
      const peered = prefix + splice(original, paragraphAt - 2, "peer");
      assert.equal(await read(page), peered, "nothing is written while locked");
      await release();
      await paper.getByText("peeritthe", { exact: false }).waitFor();
      let at = prefix.length + paragraphAt + 4;
      let expected = splice(peered, at, "the");
      await verify(expected, at + 3, "queued text follows both peer edits");

      // Enter cannot be queued: what came before is kept, the rest refused.
      await lockWith("X", at - 2);
      expected = splice(expected, at - 2, "X");
      at += 4;
      await page.keyboard.type("one");
      await page.keyboard.press("Enter");
      await page.keyboard.type("two");
      await rejected.waitFor();
      await release();
      expected = splice(expected, at, "one");
      await paper.getByText("theone", { exact: false }).waitFor();
      await verify(expected, at + 3, "nothing after Enter is written");

      // A failed render leaves the pane locked until a retry succeeds.
      // Let the compile that follows the flush finish first.
      await page.waitForTimeout(1_000);
      await worker.evaluate(() => { self.q2Fail = 1; });
      await page.evaluate(at => window.remoteInsert("Y", at), at - 2);
      expected = splice(expected, at - 2, "Y");
      await page.getByText("Could not update Visual mode", { exact: false }).waitFor();
      await paper.getByText("Yheone", { exact: false }).waitFor();
      await page.locator(".compiler-visual[aria-readonly=false]").waitFor();
      assert.equal(await read(page), expected, "the retry writes nothing");
      assert.equal(await page.locator(".pmv2-content:not(.compiler-visual)").count(), 0,
        "locked input must not eject Visual");
    } else {
      await clickText(paper.getByText(paragraph, { exact: true }), paragraph, offset);
      await page.keyboard.type("ab");
      await verify(splice(original, paragraphAt, "ab"), paragraphAt + 2, "before peer edit");
      await waitPending();
      const prefix = "Peer prefix.\n\n";
      await page.evaluate(text => window.remoteInsert(text, 0), prefix);
      await page.keyboard.type("cd");
      let expected = prefix + splice(original, paragraphAt, "abcd");
      await verify(expected, prefix.length + paragraphAt + 4, "peer edit during typing");
      await release();
      await paper.getByText("Peer prefix.", { exact: true }).waitFor();
      await verify(expected, prefix.length + paragraphAt + 4, "reconciled peer edit");

      // Enter still works while a peer's edit elsewhere is being compiled.
      await page.keyboard.press("End");
      await worker.evaluate(() => { self.q2Hold = true; });
      const suffix = "\nPeer paragraph.\n";
      await page.evaluate(({ text, at }) => window.remoteInsert(text, at), { text: suffix, at: expected.length });
      await waitPending();
      await page.keyboard.press("Enter");
      await release();
      // The compile omits the empty paragraph; the local one must survive it.
      await page.waitForTimeout(1_000);
      await page.keyboard.type("two");
      const end = expected.indexOf("target.") + "target.".length;
      expected = splice(expected + suffix, end, "\n\ntwo");
      await paper.locator("p").getByText("Peer paragraph.", { exact: true }).waitFor();
      await verify(expected, end + 5, "split during a peer's edit");

      // A collaborator's failing render must not make an unlocked pane read-only.
      await worker.evaluate(() => { self.q2Fail = 100; });
      const broken = "Broken. ";
      await page.evaluate(text => window.remoteInsert(text, 0), broken);
      await page.getByText("Could not update Visual mode", { exact: false }).waitFor();
      await page.keyboard.type("z");
      assert.equal(await read(page), broken + splice(expected, end + 5, "z"), "editable after a failed render");
      await worker.evaluate(() => { self.q2Fail = 0; });
    }
  } finally {
    await release();
  }
}

async function stressTitle(page) {
  const title = "My Title";
  const word = "Again";
  const frontMatter = `---\ntitle: ${title}\n---\n\n`;
  const body = "Unchanged prose.\n";
  const source = frontMatter + body;
  const paper = await open(page, "quarto", source);
  const at = source.indexOf(title) + title.length;
  await clickText(paper.getByText(title, { exact: true }), title, title.length);
  assert.equal(await page.evaluate(() => window.editorComponent().activeSelection().head), at);
  await page.keyboard.press("Enter");
  await page.keyboard.type(word);

  const inserted = frontMatter + word + "\n\n" + body;
  assert.equal(await read(page), inserted, "Enter after the title starts a paragraph after front matter");
  await paper.getByText(title, { exact: true }).waitFor();
  await paper.locator("p").getByText(word, { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => {
    const selection = window.editorComponent().activeSelection();
    return selection && [selection.anchor, selection.head];
  }), Array(2).fill(frontMatter.length + word.length));
  assert.equal(await page.locator(".pmv2-content:not(.compiler-visual)").count(), 0);
}

async function sustained(page) {
  const section = (label, bytes, exact) => {
    let content = "";
    for (let i = 0; content.length < bytes; i++) {
      const paragraph = `Paragraph ${label} ${i}. Ordinary prose with **emphasis** and a second sentence.\n\n`;
      const remaining = bytes - content.length;
      if (exact && remaining < paragraph.length + 3) {
        return content + "a".repeat(remaining - 2) + "\n\n";
      }
      content += paragraph;
    }
    return content;
  };
  const chapterPath = "_chapter.qmd", appendixPath = "_appendix.qmd";
  const chapterPrefix = "Redraw marker.\n\n";
  const marker = "Editable target.";
  const mainPrefix = "# Sustained typing\n\n" + marker + "\n\n";
  const includes = "{{< include _chapter.qmd >}}\n\n{{< include _appendix.qmd >}}\n";
  const requestedBytes = process.env.LIBREPAPER_Q2_SUSTAINED_BYTES;
  let sizes = [30_000, 35_000, 35_000];
  if (requestedBytes !== undefined) {
    const total = Number(requestedBytes);
    assert.ok(Number.isSafeInteger(total) && total >= 1000, "LIBREPAPER_Q2_SUSTAINED_BYTES must be an integer of at least 1000");
    const prose = total - Buffer.byteLength(mainPrefix + includes + chapterPrefix);
    sizes = [Math.floor(prose * 0.3), Math.floor(prose * 0.35)];
    sizes.push(prose - sizes[0] - sizes[1]);
  }
  const contents = ["main", "chapter", "appendix"].map((label, index) =>
    section(label, sizes[index], requestedBytes !== undefined));
  let chapter = chapterPrefix + contents[1];
  const appendix = contents[2];
  const original = mainPrefix + contents[0] + includes;
  const bytes = Buffer.byteLength(original + chapter + appendix);
  if (requestedBytes !== undefined) assert.equal(bytes, Number(requestedBytes));
  const start = performance.now();
  const paper = await open(page, "quarto", original, { ...project, [chapterPath]: chapter, [appendixPath]: appendix },
    { openTimeout: requestedBytes === undefined ? 8_000 : 60_000 });
  await paper.getByText("Redraw marker.", { exact: true }).waitFor();
  const visualOpenMs = performance.now() - start;
  const [chapterId, appendixId] = await page.evaluate(paths => paths.map(path => window.testFileId(path)),
    [chapterPath, appendixPath]);
  assert.ok(chapterId && appendixId, "includes have independent collaborative sources");
  const worker = page.workers().find(candidate => new URL(candidate.url()).pathname === "/q2-preview-worker.js");
  assert.ok(worker, "resident Q2 worker");
  const workerSamples = () => worker.evaluate(() => self.q2Timings);
  const initial = (await workerSamples()).at(-1);
  await clickText(paper.getByText(marker, { exact: true }), marker, 4);
  const at = original.indexOf(marker) + 4;
  await page.evaluate(() => {
    const editor = document.querySelector(".compiler-visual");
    window.q2Sustained = { frames: [], redrawnAt: 0 };
    editor.addEventListener("keydown", event => {
      if (event.key !== "x") return;
      const start = performance.now();
      requestAnimationFrame(() => window.q2Sustained.frames.push(performance.now() - start));
    }, { capture: true });
    new MutationObserver(() => {
      const { marker, redrawnAt } = window.q2Sustained;
      if (marker && !redrawnAt && [...editor.querySelectorAll("p")].some(p => p.textContent === marker)) {
        window.q2Sustained.redrawnAt = performance.timeOrigin + performance.now();
      }
    }).observe(editor, { subtree: true, characterData: true, childList: true });
  });

  const redraw = [], afterWorker = [], memory = [];
  for (let burst = 1; burst <= 20; burst++) {
    for (let edit = 0; edit < 5; edit++) await page.keyboard.press("x");
    const count = burst * 5;
    const expected = original.slice(0, at) + "x".repeat(count) + original.slice(at);
    const verify = async () => {
      assert.equal(await read(page), expected, `main after ${count} edits`);
      assert.equal(await page.evaluate(() => window.editorComponent().activeSelection().head), at + count);
    };
    await verify();
    // A peer edit in an included source gives PM a new DOM node that local
    // typing cannot produce. Use that node to observe asynchronous redraw.
    const prefix = "Q".repeat(burst);
    const nextMarker = prefix + "Redraw marker.";
    chapter = "Q" + chapter;
    const begin = await page.evaluate(({ chapterId, nextMarker }) => {
      Object.assign(window.q2Sustained, { marker: nextMarker, redrawnAt: 0 });
      const before = performance.timeOrigin + performance.now();
      window.remoteInsert("Q", 0, chapterId);
      return before;
    }, { chapterId, nextMarker });
    await paper.getByText(nextMarker, { exact: true }).waitFor({ timeout: 30_000 });
    const mounted = await page.evaluate(() => ({
      redrawnAt: window.q2Sustained.redrawnAt,
      pageHeapBytes: performance.memory?.usedJSHeapSize ?? null,
    }));
    assert.ok(mounted.redrawnAt >= begin, "mounted compiler Visual reconciled the include");
    const workerSample = (await workerSamples()).at(-1);
    assert.ok(workerSample.at >= begin && workerSample.at <= mounted.redrawnAt, "matched worker result");
    redraw.push(mounted.redrawnAt - begin);
    afterWorker.push(mounted.redrawnAt - workerSample.at);
    memory.push({ burst, pageHeapBytes: mounted.pageHeapBytes, wasmBytes: workerSample.wasmBytes });
    await verify();
    assert.deepEqual(await page.evaluate(ids => ids.map(id => window.fileText(id)), [chapterId, appendixId]),
      [chapter, appendix]);
    assert.equal(await page.locator(".pmv2-content:not(.compiler-visual)").count(), 0, "no legacy fallback");
  }
  const frames = await page.evaluate(() => window.q2Sustained.frames);
  assert.equal(frames.length, 100);
  const timings = await workerSamples();
  const warm = timings.filter(sample => sample.at > initial.at);
  console.log(JSON.stringify({ q2Sustained: {
    bytes,
    visualOpenMs, edits: 100, bursts: 20, keydownToFrameMs: quantiles(frames),
    workerRenderMs: quantiles(warm.map(sample => sample.renderMs)), includeEditToRedrawMs: quantiles(redraw),
    workerToRedrawMs: quantiles(afterWorker), initialWasmBytes: initial.wasmBytes, memory,
  } }));
}

async function groupScroll(page) {
  const startMarker = "Grouped article start target.";
  const middleMarker = "Grouped article middle target.";
  const endMarker = "Grouped article end target.";
  const paragraph = index =>
    `Windowed paragraph ${index}. Ordinary prose remains editable after projection.`;
  const paragraphs = Array.from({ length: 14_000 }, (_, index) => paragraph(index));
  const middle = Math.floor(paragraphs.length / 2);
  let source = [
    "# Grouped scroll article", startMarker,
    ...paragraphs.slice(0, middle), middleMarker,
    ...paragraphs.slice(middle), endMarker,
  ].join("\n\n") + "\n";
  assert.ok(Buffer.byteLength(source) >= 1_000_000, "scroll fixture is at least 1 MB");

  const paper = await open(page, "quarto", source, project, { openTimeout: 60_000 });
  assert.ok(await paper.locator(".compiler-visual-window").count(),
    "long article uses grouped visual projection");
  const scrollState = () => page.evaluate(() => {
    const editor = document.querySelector(".compiler-visual").closest(".pm-app-scroll");
    return { top: editor.scrollTop, height: editor.scrollHeight, client: editor.clientHeight };
  });
  const scrollTo = position => page.evaluate(position => {
    const editor = document.querySelector(".compiler-visual").closest(".pm-app-scroll");
    editor.scrollTop = position === "end" ? editor.scrollHeight : Math.floor(editor.scrollHeight / 2);
  }, position);
  const head = () => page.evaluate(() => window.editorComponent().activeSelection().head);

  await scrollTo("end");
  const endTarget = paper.getByText(endMarker, { exact: true });
  await endTarget.waitFor({ state: "attached" });
  assert.ok((await scrollState()).top > 0, "end jump moved the actual scroll container");
  await clickText(endTarget, endMarker, endMarker.length);
  const endAt = source.indexOf(endMarker) + endMarker.length;
  assert.equal(await head(), endAt, "caret reaches the near-end grouped paragraph");
  await page.keyboard.type("X");
  source = source.slice(0, endAt) + "X" + source.slice(endAt);
  assert.equal(await read(page), source, "near-end edit preserves the full source");

  await scrollTo("middle");
  const middleTarget = paper.getByText(middleMarker, { exact: true });
  await middleTarget.waitFor({ state: "attached" });
  assert.ok((await scrollState()).top > 0, "middle jump moved the actual scroll container");
  await clickText(middleTarget, middleMarker, middleMarker.length);
  const middleAt = source.indexOf(middleMarker) + middleMarker.length;
  assert.equal(await head(), middleAt, "caret reaches the middle grouped paragraph");
  const beforePeer = await scrollState();
  const middleBoxBefore = await middleTarget.boundingBox();
  assert.ok(middleBoxBefore, "middle marker is visible before peer reprojection");
  await page.evaluate(() => window.remoteInsert("Peer scroll prefix.\n\n", 0));
  const prefix = "Peer scroll prefix.\n\n";
  source = prefix + source;
  await paper.getByText("Peer scroll prefix.", { exact: true }).waitFor({ state: "attached", timeout: 15000 });
  const afterPeer = await scrollState();
  const middleBoxAfter = await middleTarget.boundingBox();
  assert.ok(middleBoxAfter, "middle marker remains visible after peer reprojection");
  assert.ok(Math.abs(afterPeer.top - beforePeer.top) < Math.max(320, beforePeer.client * 0.75),
    `peer reprojection caused a large scroll jump (${beforePeer.top} -> ${afterPeer.top})`);
  assert.ok(Math.abs(middleBoxAfter.y - middleBoxBefore.y) < Math.max(320, beforePeer.client * 0.75),
    `middle marker moved too far (${middleBoxBefore.y} -> ${middleBoxAfter.y})`);
  assert.equal(await read(page), source, "peer reprojection preserves the source");
  assert.equal(await head(), prefix.length + middleAt, "peer reprojection preserves the middle caret");
  await page.keyboard.type("Y");
  source = source.slice(0, prefix.length + middleAt) + "Y" + source.slice(prefix.length + middleAt);
  assert.equal(await read(page), source, "middle edit remains source-backed after reprojection");
}

const paragraphGroupSource = () => Array.from({ length: 12000 }, (_, index) =>
  `Boundary paragraph ${index}. Ordinary prose keeps this example close to a long research article.`).join("\n\n") + "\n";

async function paragraphGroups(page) {
  let source = paragraphGroupSource();
  const paper = await open(page, "quarto", source, project, { openTimeout: 60_000 });
  const groups = paper.locator(".compiler-visual-window");
  assert.equal(await groups.first().locator("p").count(), 40);
  assert.equal(await groups.nth(1).locator("p").count(), 40);

  const fileText = () => page.evaluate(() => window.fileText(window.testFileId("paper.qmd")));
  const caret = () => page.evaluate(() => window.editorComponent().activeSelection().head);
  const insertAt = async (at, text) => {
    await page.evaluate(pos => window.editorComponent().selectIn(window.activeFile(), pos, pos, { focus: true }), at);
    await page.keyboard.type(text);
  };

  const first = "Boundary paragraph 39.";
  const second = "Boundary paragraph 40.";
  let at = source.indexOf(first) + first.length;
  await insertAt(at, "X");
  source = source.slice(0, at) + "X" + source.slice(at);
  assert.equal(await read(page), source, "edit before the group boundary preserves exact source");
  assert.equal(await caret(), at + 1, "caret advances before the boundary");

  at = source.indexOf(second) + second.length;
  await insertAt(at, "Y");
  source = source.slice(0, at) + "Y" + source.slice(at);
  assert.equal(await read(page), source, "edit after the group boundary preserves exact source");
  assert.equal(await caret(), at + 1, "caret advances after the boundary");

  const beforeCross = source;
  const from = source.indexOf(first) + first.length - 4;
  const to = source.indexOf(second) + second.length + 4;
  const replacement = "Z";
  await page.evaluate(({ from, to }) =>
    window.editorComponent().selectIn(window.activeFile(), from, to, { focus: true }), { from, to });
  assert.equal(await caret(), to, "native selection reaches across both visual groups");
  await page.keyboard.type(replacement);
  source = source.slice(0, from) + replacement + source.slice(to);
  assert.equal(await read(page), source, "cross-boundary replacement writes exact source");
  assert.equal(await caret(), from + replacement.length, "cross-boundary replacement leaves the caret at its end");

  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForFunction(expected => window.currentText() === expected, beforeCross);
  assert.equal(await read(page), beforeCross, "undo restores both groups byte-for-byte");
  assert.equal(await fileText(), beforeCross, "undo restores the collaborative source");

  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
  assert.equal(await read(page), source, "redo restores the cross-boundary replacement");
  assert.equal(await caret(), from + replacement.length, "redo restores the caret after the replacement");
  assert.equal(await fileText(), source, "redo preserves the collaborative source");
}

async function groupStructure(page) {
  let source = paragraphGroupSource();
  const paper = await open(page, "quarto", source, project, { openTimeout: 60_000 });
  const groups = paper.locator(".compiler-visual-window");
  await groups.first().waitFor({ state: "visible", timeout: 60_000 });
  assert.equal(await groups.first().locator("p").count(), 40, "first structural group has 40 paragraphs");

  const head = () => page.evaluate(() => window.editorComponent().activeSelection().head);
  const fileText = () => page.evaluate(() => window.fileText(window.testFileId("paper.qmd")));
  const second = "Boundary paragraph 40.";
  const secondAt = source.indexOf(second);
  await page.evaluate(at => window.editorComponent().selectIn(window.activeFile(), at, at, { focus: true }), secondAt);
  await page.keyboard.press("Backspace");
  source = source.slice(0, secondAt - 2) + source.slice(secondAt);
  await page.waitForFunction(expected => window.currentText() === expected, source);
  assert.equal(await read(page), source, "Backspace at the group boundary bridges adjacent paragraphs");
  assert.equal(await head(), secondAt - 2, "boundary Backspace leaves the caret at the join");
  await page.keyboard.press("ControlOrMeta+z");
  const original = paragraphGroupSource();
  await page.waitForFunction(expected => window.currentText() === expected, original);
  source = original;
  assert.equal(await fileText(), source, "undo restores the exact grouped source");
  await paper.locator("p").filter({ hasText: /^Boundary paragraph 40\./ }).waitFor({ state: "attached", timeout: 15000 });

  const first = "Boundary paragraph 39.";
  const splitAt = source.indexOf(first) + first.length + 1;
  const inserted = "Inserted boundary paragraph. ";
  await page.evaluate(at => window.editorComponent().selectIn(window.activeFile(), at, at, { focus: true }), splitAt);
  await page.keyboard.press("Enter");
  await page.keyboard.type(inserted);
  source = source.slice(0, splitAt) + "\n\n" + inserted + source.slice(splitAt);
  await page.waitForFunction(expected => window.currentText() === expected, source);
  assert.equal(await read(page), source, "Enter and typing split the paragraph without losing source bytes");
  assert.equal(await head(), splitAt + 2 + inserted.length, "typed structural paragraph leaves the caret at its end");
  await paper.getByText(inserted, { exact: false }).waitFor();

  const insertedAt = source.indexOf(inserted);
  await page.evaluate(({ from, to }) =>
    window.editorComponent().selectIn(window.activeFile(), from, to, { focus: true }),
  { from: insertedAt, to: insertedAt + inserted.length });
  await page.evaluate(() => window.editorComponent().editCommand("heading-3"));
  source = source.slice(0, insertedAt) + "### " + source.slice(insertedAt);
  await page.waitForFunction(expected => window.currentText() === expected, source);
  assert.equal(await read(page), source, "heading toolbar promotes the inserted boundary paragraph");
  await paper.locator("h3").filter({ hasText: inserted }).waitFor();
  assert.equal(await fileText(), source, "heading promotion preserves the collaborative source");
}

async function scenario(page, name, run) {
  try {
    await run(page);
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      panes: Array.from(document.querySelectorAll(".pmv2-content, .cm-content")).map(element => ({
        className: element.className,
        locked: element.getAttribute("aria-readonly"),
        text: element.innerText.slice(0, 1500),
      })),
      source: window.currentText?.()?.slice(0, 1500),
      workerPosts: window.q2WorkerPosts,
    })).catch(() => null);
    throw new Error(`Q2 ${name}: ${error.message}\n${JSON.stringify(diagnostic)}`, { cause: error });
  }
}

export async function checkQ2Visual(page, mode) {
  assert.ok(["matrix", "bench", "both", "sustained", "groups", "stress"].includes(mode),
    "LIBREPAPER_Q2_VISUAL must be matrix, bench, both, sustained, groups, or stress");
  page.setDefaultTimeout(8_000);
  if (mode === "stress") {
    const failures = [];
    const exercises = ["heading", "history", "peer", "locked-input", "glyph", "title"];
    const selected = process.env.LIBREPAPER_Q2_STRESS_CASE;
    assert.ok(selected === undefined || exercises.includes(selected),
      "LIBREPAPER_Q2_STRESS_CASE must be heading, history, peer, locked-input, glyph, or title");
    for (const exercise of selected === undefined ? exercises : [selected]) {
      try {
        await scenario(page, `stress ${exercise}`, exercise === "title" ? stressTitle : exercise === "glyph" ? glyphDeletion : () => stress(page, exercise));
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join("\n"));
    return;
  }
  if (mode === "sustained") return scenario(page, "sustained benchmark", sustained);
  if (mode === "groups") {
    await scenario(page, "paragraph groups", paragraphGroups);
    await scenario(page, "group structure", groupStructure);
    return scenario(page, "scroll and peer edits", groupScroll);
  }
  if (mode !== "bench") {
    await scenario(page, "artifact", artifact);
    await scenario(page, "editing", interactions);
    await scenario(page, "presence selection race", presenceSelectionRace);
    await scenario(page, "Vim keys", vimKeys);
    await scenario(page, "clipboard and drag", clipboardAndDrag);
    await scenario(page, "Source fallback", sourceFallback);
    await scenario(page, "Quarto preamble host", quartoPreambleHost);
    await scenario(page, "preamble overlay sizing", preambleOverlaySizing);
    await scenario(page, "tutorial figure and include pencils", tutorialFigureAndInclude);
    await scenario(page, "includes and saved results", includedAndSaved);
    await scenario(page, "tutorial chunk pencils", tutorialChunkPencils);
    await scenario(page, "adjacent executable chunk pencils", adjacentExecutableChunkPencils);
    await scenario(page, "explicit HTML and legacy knitr", htmlTargetAndKnitr);
    await scenario(page, "code cell click and scroll", codeCellClickAndScroll);
    await scenario(page, "tidy HTML lines", htmlLines);
  }
  if (mode !== "matrix") await scenario(page, "benchmark", benchmark);
}
