import assert from "node:assert/strict";

const sentinel = "UNTOUCHED CLIPBOARD";
const spellings = {
  latex: { bold: ["\\textbf{", "}"], escape: "\\%", object: "\\cite{smith2020}", comment: "% kept note" },
  typst: { bold: ["*", "*"], escape: "\\#", object: "@smith2020", comment: "// kept note" },
  markdown: { bold: ["**", "**"], escape: "\\*", object: "@smith2020", comment: "<!-- kept note -->" },
  quarto: { bold: ["**", "**"], escape: "\\*", object: "@smith2020", comment: "<!-- kept note -->" },
};

/** Real Chromium shortcuts and system clipboard; standalone V2 page is already loaded. */
export async function checkV2Clipboard(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.evaluate(() => {
    window.v2ClipboardEvents = [];
    for (const type of ["copy", "cut"]) document.addEventListener(type, event =>
      window.v2ClipboardEvents.push({ type, handled: event.defaultPrevented }));
  });
  const seed = () => page.evaluate(async text => {
    await navigator.clipboard.writeText(text);
    window.v2ClipboardEvents.length = 0;
  }, sentinel);
  const clipboardIs = async (expected, label) => {
    let actual;
    for (let attempt = 0; attempt < 40; attempt++) {
      actual = await page.evaluate(() => navigator.clipboard.readText());
      if (actual === expected) break;
      await page.waitForTimeout(25);
    }
    assert.equal(actual, expected, label);
  };
  const plainOnly = async label => assert.deepEqual(await page.evaluate(async () =>
    (await navigator.clipboard.read()).flatMap(item => item.types)), ["text/plain"], `${label}: no ProseMirror HTML`);
  const sourceIs = async (expected, label) => assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected, label);
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const select = (anchor, head) => page.evaluate(({ anchor, head }) =>
    window.pmV2Demo.editor.selectSource(anchor, head), { anchor, head });
  const press = async (key, type, label) => {
    await page.keyboard.press(`${modifier}+${key}`);
    assert.deepEqual(await page.evaluate(() => window.v2ClipboardEvents), [{ type, handled: true }], `${label}: V2 owns one real ${type} event`);
  };

  for (const [format, { bold: [open, close], escape, object, comment }] of Object.entries(spellings)) {
    await checkPlainMove(page, format, mount, sourceIs);
    const bold = `${open}bold words${close}`;
    const preserved = `Alpha ${open}bold words${close} ${object} end.\n\nGamma delta.\n\nPaste here.`;
    await mount(format, preserved);
    await seed();
    const boldAt = preserved.indexOf("bold words");
    await select(boldAt, boldAt + "bold words".length);
    await press("c", "copy", `${format}: save formatted clipboard before refused cut`);
    await clipboardIs(`${open}bold words${close}`, `${format}: copied whole native style`);
    const protectedAt = preserved.indexOf(object);
    const protectedRange = [protectedAt, protectedAt + object.length];
    await page.evaluate(() => { window.v2ClipboardEvents.length = 0; });
    await select(...protectedRange);
    await press("x", "cut", `${format}: refuse cut of protected object after formatted copy`);
    await sourceIs(preserved, `${format}: refused cut preserves exact source`);
    await clipboardIs(bold, `${format}: refused cut preserves formatted clipboard`);
    assert.match(await page.locator(".pmv2-edit-status").textContent(), /\S/, `${format}: refused cut has feedback`);
    const pasteAt = preserved.indexOf("here.");
    await select(pasteAt, pasteAt + 4);
    await page.keyboard.press(`${modifier}+v`);
    const formattedPaste = preserved.slice(0, pasteAt) + `${open}bold words${close}` + preserved.slice(pasteAt + 4);
    await page.waitForFunction(value => window.pmV2Demo.source !== value, preserved);
    await sourceIs(formattedPaste, `${format}: prior formatted paste survives refused cut`);
    assert.equal(await page.locator(".pmv2-content p").filter({ hasText: "Paste" }).locator("strong").textContent(), "bold words");
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(preserved, `${format}: undo formatted paste restores exact source`);
    await select(...protectedRange);
    await page.keyboard.press("Delete");
    await sourceIs(preserved, `${format}: refused protected-object Delete preserves source`);
    await page.waitForFunction(() => Boolean(document.querySelector(".pmv2-edit-status")?.textContent.trim()));
    const statusLink = format === "latex" ? String.raw`\href{https://example.org}{the paper}`
      : format === "typst" ? '#link("https://example.org")[the paper]' : "[the paper](https://example.org)";
    const linked = `Before ${statusLink} after.`;
    await mount(format, linked);
    const linkAt = linked.indexOf("paper") + 2;
    await select(linkAt, linkAt);
    await page.keyboard.press("Enter");
    await sourceIs(linked, `${format}: refused split inside link preserves source`);
    await page.waitForFunction(() => Boolean(document.querySelector(".pmv2-edit-status")?.textContent.trim()));
    const source = `Alpha beta ${bold} rate ${escape} see ${object} end.\n\n${comment}\n\nGamma delta.`;
    const span = (first, last = first) => {
      const from = source.indexOf(first);
      return [from, source.indexOf(last, from) + last.length];
    };
    await mount(format, source);

    for (const [name, [from, to], expected] of [
      ["plain text", span("beta"), "beta"],
      ["reversed selection", span("beta").reverse(), "beta"],
      ["whole bold", span("bold words"), bold],
      ["part of bold", span("words"), "words"],
      ["across a bold delimiter", span("beta", "bold"), "beta bold"],
      ["escape", span(escape), escape],
      ["opaque object", span(object), object],
      ["text around an object", span("see", "end"), `see ${object} end`],
      ["several blocks", span("end", "Gamma"), `end.\n\n${comment}\n\nGamma`],
    ]) {
      const label = `${format}: copy ${name}`;
      await seed();
      await select(from, to);
      await press("c", "copy", label);
      await clipboardIs(expected, label);
      await plainOnly(label);
      await sourceIs(source, label);
    }

    await seed();
    await select(0, 0);
    for (let index = 0; index < 5; index++) await page.keyboard.press("Shift+ArrowRight");
    await press("c", "copy", `${format}: keyboard selection`);
    await clipboardIs("Alpha", `${format}: copy a keyboard selection`);

    await seed();
    await select(3, 3);
    for (const key of ["c", "x"]) await page.keyboard.press(`${modifier}+${key}`);
    await clipboardIs(sentinel, `${format}: an empty selection leaves the clipboard alone`);
    await sourceIs(source, `${format}: an empty selection cuts nothing`);

    for (const [name, text, native] of [["plain text", "beta", "beta"], ["part of bold", "old", "old"],
      ["whole bold", "bold words", bold], ["escape", escape, escape]]) {
      const label = `${format}: cut ${name}`;
      await seed();
      await select(...span(text));
      await press("x", "cut", label);
      await sourceIs(source.replace(native, ""), label);
      await clipboardIs(native, label);
      await plainOnly(label);
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(source, `${label}, then undo`);
    }

    // A complete wrapper with adjacent prose is one safe native replacement.
    const mixed = `beta ${bold}`, mixedRange = span("beta", "bold words");
    const assertCaret = async (at, prefix) => {
      assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, at);
      assert.deepEqual(await page.evaluate(() => {
        const selection = getSelection(), paragraph = document.querySelector(".pmv2-content p");
        const before = document.createRange();
        before.selectNodeContents(paragraph);
        before.setEnd(selection.anchorNode, selection.anchorOffset);
        return { collapsed: selection.isCollapsed, before: before.toString() };
      }), { collapsed: true, before: prefix }, `${format}: native and visible caret agree`);
    };
    await mount(format, source);
    assert.equal(await select(...mixedRange), true);
    await page.keyboard.type("R");
    const replaced = source.replace(mixed, "R");
    await sourceIs(replaced, `${format}: replace plain text and whole bold`);
    assert.equal(await page.locator(".pmv2-content strong").count(), 0);
    await assertCaret(source.indexOf("beta") + 1, "Alpha R");
    await page.keyboard.type("x");
    await sourceIs(replaced.replace("Alpha R", "Alpha Rx"), `${format}: next key follows replacement`);
    await assertCaret(source.indexOf("beta") + 2, "Alpha Rx");
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(replaced, `${format}: undo next key`);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source, `${format}: undo restores exact mixed native wrapper`);
    assert.equal(await page.locator(".pmv2-content strong").textContent(), "bold words");

    await mount(format, source);
    await seed();
    assert.equal(await select(...mixedRange), true);
    await press("x", "cut", `${format}: cut plain text plus full bold`);
    await clipboardIs(mixed, `${format}: complete mixed native clipboard`);
    await sourceIs(source.replace(mixed, ""), `${format}: cut complete mixed owner`);
    await assertCaret(source.indexOf("beta"), "Alpha ");
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source, `${format}: undo complete mixed cut`);
    assert.equal(await page.locator(".pmv2-content strong").textContent(), "bold words");

    await mount(format, source);
    await page.evaluate(() => navigator.clipboard.writeText("Pasted"));
    assert.equal(await select(...mixedRange), true);
    await page.keyboard.press(`${modifier}+v`);
    const pasted = source.replace(mixed, "Pasted");
    await page.waitForFunction(value => window.pmV2Demo.source === value, pasted);
    await sourceIs(pasted, `${format}: plain paste replaces complete mixed owner`);
    await assertCaret(source.indexOf("beta") + 6, "Alpha Pasted");
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source, `${format}: undo plain mixed paste`);
    assert.equal(await page.locator(".pmv2-content strong").textContent(), "bold words");

    const visible = await page.locator(".pmv2-content").textContent();
    for (const [name, range] of [["opaque object", span(object)], ["across a comment block", span("end", "Gamma")]]) {
      const label = `${format}: refused cut of ${name}`;
      await seed();
      await select(...range);
      await press("x", "cut", label);
      await clipboardIs(sentinel, `${label} keeps the clipboard`);
      await sourceIs(source, `${label} keeps the source`);
      assert.equal(await page.locator(".pmv2-content").textContent(), visible, `${label} keeps the view`);
    }

    // The overlay and the native source pane are ordinary inputs.
    await page.locator(".pmv2-opaque").filter({ hasText: object }).click();
    const input = page.locator(".pmv2-source-overlay textarea");
    assert.equal(await input.inputValue(), object);
    for (const [key, left] of [["c", object], ["x", ""]]) {
      await seed();
      await input.focus();
      await page.keyboard.press(`${modifier}+a`);
      await page.keyboard.press(`${modifier}+${key}`);
      await clipboardIs(object, `${format}: source overlay ${key}`);
      assert.equal(await input.inputValue(), left);
    }
    await page.locator('.pmv2-source-overlay [data-pmv2-object="cancel"]').click();
    await sourceIs(source, `${format}: a cancelled overlay cut changes nothing`);
    await seed();
    await page.locator("#v2-source").focus();
    await page.keyboard.press(`${modifier}+a`);
    await page.keyboard.press(`${modifier}+c`);
    await clipboardIs(source, `${format}: native source pane copy`);

    const block = format === "latex" ? "\\begin{verbatim}\nkept\n\\end{verbatim}" : "```text\nkept\n```";
    const blocks = `Before.\n\n${block}\n\nAfter.`;
    await mount(format, blocks);
    await seed();
    await select(0, blocks.length);
    await press("c", "copy", `${format}: block object`);
    await clipboardIs(blocks, `${format}: a block object between paragraphs is copied whole`);

    const table = format === "latex" ? String.raw`\begin{tabular}{ll}
Planet & Value \\
Mercury & 57.9 \\
\end{tabular}` : format === "typst" ? `#table(columns: 2,
  table.header[Planet][Value],
  [Mercury], [57.9],
)` : `| Planet | Value |
| --- | --- |
| Mercury | 57.9 |`;
    const tableSource = `Before.\n\n${table}\n\nAfter.`;
    await mount(format, tableSource);
    await page.locator(".pmv2-content table").waitFor({ state: "visible" });
    const mercury = tableSource.indexOf("Mercury"), planet = tableSource.indexOf("Planet");
    for (const [name, from, to, expected] of [
      ["partial cell", mercury + 1, mercury + 5, "ercu"],
      ["whole cell", mercury, mercury + 7, "Mercury"],
      ["cross cells", planet + 1, mercury + 3, table],
      ["reversed cross cells", mercury + 3, planet + 1, table],
    ]) {
      const label = `${format}: table copy ${name}`;
      await seed();
      assert.equal(await select(from, to), true, `${label} maps the selection`);
      await press("c", "copy", label);
      await clipboardIs(expected, label);
      await plainOnly(label);
      await sourceIs(tableSource, `${label} leaves native table bytes intact`);
    }
    const tableVisible = await page.locator(".pmv2-content").textContent();
    for (const [from, to] of [[planet + 1, mercury + 3], [mercury + 3, planet + 1]]) {
      const label = `${format}: refused cross-cell cut`;
      await seed();
      assert.equal(await select(from, to), true);
      await press("x", "cut", label);
      await clipboardIs(sentinel, `${label} leaves clipboard unchanged`);
      await sourceIs(tableSource, `${label} leaves source unchanged`);
      assert.equal(await page.locator(".pmv2-content").textContent(), tableVisible, `${label} leaves projection unchanged`);
    }

    if (format === "latex" || format === "markdown") {
      const figure = format === "latex" ? String.raw`\begin{figure}
\includegraphics{plot.png}
\caption{Old view}
\end{figure}` : "![Old view](plot.png)";
      const figureSource = `Before prose.\n\n${figure}\n\nAfter.`;
      await mount(format, figureSource);
      const range = [figureSource.indexOf("prose"), figureSource.indexOf("Old") + 3];
      const expected = `prose.\n\n${figure}`;
      for (const reverse of [false, true]) {
        const selected = reverse ? [...range].reverse() : range, label = `${format}: prose/figure boundary ${reverse ? "backward" : "forward"}`;
        await seed();
        assert.equal(await select(...selected), true);
        await press("c", "copy", label);
        await clipboardIs(expected, `${label}: exact prose plus complete native figure without extra newlines`);
        await sourceIs(figureSource, `${label}: copying leaves exact source`);
        await seed();
        assert.equal(await select(...selected), true);
        await press("x", "cut", label);
        await clipboardIs(sentinel, `${label}: refused cut keeps clipboard`);
        await sourceIs(figureSource, `${label}: refused cut keeps source`);
        assert.equal(await page.locator(".pmv2-content figure figcaption").textContent(), "Old view");
      }
    }

    if (format !== "markdown" && format !== "quarto") continue;
    // These cases need the parser that projects link labels as fields with
    // a link extent, and its guard against emptying a label.
    const link = "[the paper](https://example.org)", linkSource = `Before ${link} after.`;
    const range = (first, last = first) => [linkSource.indexOf(first), linkSource.indexOf(last) + last.length];
    await mount(format, linkSource);
    for (const [name, selected, expected] of [["part of a label", range("paper"), "paper"],
      ["whole label", range("the paper"), "the paper"], ["across a label edge", range("Before", "the"), `Before ${link}`]]) {
      const label = `${format}: copy ${name}`;
      await seed();
      await select(...selected);
      await press("c", "copy", label);
      await clipboardIs(expected, label);
      await sourceIs(linkSource, label);
    }
    for (const [name, selected] of [["across a label edge", range("Before", "the")], ["the whole label", range("the paper")]]) {
      const label = `${format}: refused cut of ${name}`;
      await seed();
      await select(...selected);
      await press("x", "cut", label);
      await clipboardIs(sentinel, `${label} keeps the clipboard`);
      await sourceIs(linkSource, `${label} keeps the source`);
    }
  }
}

/** A real mouse move; mount and sourceIs may target the standalone or app host. */
export async function checkPlainMove(page, format, mount, sourceIs) {
  const dragSource = "Before move after.\n\nTarget.";
  await mount(format, dragSource);
  const points = await page.evaluate(() => {
    const root = document.querySelector(".pmv2-content"), walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node, from, target;
    while ((node = walker.nextNode())) {
      if (node.textContent.includes("move")) {
        const at = node.textContent.indexOf("move"), range = document.createRange();
        range.setStart(node, at); range.setEnd(node, at + 4);
        const rect = range.getBoundingClientRect();
        from = { left: rect.left, right: rect.right, y: (rect.top + rect.bottom) / 2 };
      }
      if (node.textContent === "Target.") {
        const range = document.createRange();
        range.setStart(node, 6); range.collapse(true);
        const rect = range.getBoundingClientRect();
        target = { x: rect.left, y: (rect.top + rect.bottom) / 2 };
      }
    }
    return { from, target };
  });
  assert.ok(points.from); assert.ok(points.target);
  await page.mouse.move(points.from.left + 1, points.from.y);
  await page.mouse.down();
  await page.mouse.move(points.from.right - 1, points.from.y, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection()?.toString()), "move", `${format}: actual mouse-selected drag text`);
  await page.mouse.move((points.from.left + points.from.right) / 2, points.from.y);
  await page.mouse.down();
  await page.mouse.move(points.target.x, points.target.y, { steps: 12 });
  await page.mouse.up();
  const moved = "Before  after.\n\nTargetmove.";
  await sourceIs(moved, `${format}: real internal drag moves text at both native ends`);
  assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), ["Before  after.", "Targetmove."]);
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.keyboard.press(`${modifier}+z`);
  await sourceIs(dragSource, `${format}: one undo restores both drag ends`);
  assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), ["Before move after.", "Target."]);
}
