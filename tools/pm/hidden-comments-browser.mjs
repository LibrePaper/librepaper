import assert from "node:assert/strict";

const fixtures = {
  latex: {
    source: String.raw`\documentclass{article}
\begin{document}
Before inline % hidden INLINE note
after visible sentence. Literal \% delimiter stays.
% standalone HIDDEN note
Last visible sentence.
\end{document}`,
    control: String.raw`\documentclass{article}
\begin{document}
Before inline after visible sentence. Literal \% delimiter stays.
Last visible sentence.
\end{document}`,
    literal: "Literal % delimiter stays.",
  },
  typst: {
    source: "Before inline // hidden INLINE note\nafter visible sentence. Literal \\// delimiter stays.\n\n/* standalone HIDDEN note */\n\nLast visible sentence.\n",
    control: "Before inline \nafter visible sentence. Literal \\// delimiter stays.\n\nLast visible sentence.\n",
    literal: "Literal // delimiter stays.",
  },
  markdown: {
    source: "Before inline <!-- hidden INLINE note --> after visible sentence. Literal \\<!-- delimiter stays.\n\n<!-- standalone HIDDEN note -->\n\nLast visible sentence.\n",
    control: "Before inline  after visible sentence. Literal \\<!-- delimiter stays.\n\n\nLast visible sentence.\n",
    literal: "Literal <!– delimiter stays.",
  },
  quarto: {
    source: "Before inline <!-- hidden INLINE note --> after visible sentence. Literal \\<!-- delimiter stays.\n\n<!-- standalone HIDDEN note -->\n\nLast visible sentence.\n",
    control: "Before inline  after visible sentence. Literal \\<!-- delimiter stays.\n\n\nLast visible sentence.\n",
    literal: "Literal <!– delimiter stays.",
  },
};

export async function checkHiddenComments(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const head = () => page.evaluate(() => document.querySelector(".pm-paper").pmEditor.state.selection.head);
  const settleLayout = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const layout = () => editor.evaluate(root => {
    const bounds = root.getBoundingClientRect();
    return [...root.querySelectorAll("p")].map(paragraph => {
      const rect = paragraph.getBoundingClientRect();
      return [paragraph.textContent, rect.x - bounds.x, rect.y - bounds.y, rect.width, rect.height];
    });
  });
  const seamDistance = async () => {
    assert.ok(await page.evaluate(() => window.caretAt("inline", 6)));
    const from = await head();
    assert.ok(await page.evaluate(() => window.caretAt("after", 0)));
    return (await head()) - from;
  };

  for (const [format, fixture] of Object.entries(fixtures)) {
    const { source } = fixture;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: escaped delimiter spelling is exact initially`);
    const visibleText = await editor.textContent();
    assert.match(visibleText, /Before inline/);
    assert.match(visibleText, /after visible sentence/);
    assert.match(visibleText, /Last visible sentence/);
    assert.doesNotMatch(visibleText, /hidden INLINE|standalone HIDDEN/);
    assert.ok(visibleText.includes(fixture.literal), `${format}: escaped comment delimiters stay visible`);
    const accessibility = await editor.ariaSnapshot();
    assert.doesNotMatch(accessibility, /hidden INLINE|standalone HIDDEN/,
      `${format}: hidden comments are absent from the accessibility tree`);

    await settleLayout();
    const hiddenLayout = await layout();
    const hiddenSeamDistance = await seamDistance();
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source: fixture.control });
    await editor.waitFor({ state: "visible" });
    await settleLayout();
    assert.deepEqual(await layout(), hiddenLayout, `${format}: hidden comments add no inline or standalone layout geometry`);
    const controlSeamDistance = await seamDistance();
    assert.equal(hiddenSeamDistance, controlSeamDistance, `${format}: comment adds no caret stops across inline seam`);

    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    assert.ok(await page.evaluate(() => window.caretAt("inline", 6)), `${format}: caret reaches inline seam`);
    const traversalStart = await head();
    assert.ok(await page.evaluate(() => window.caretAt("after", 0)), `${format}: caret reaches text after inline comment`);
    const traversalTarget = await head();
    assert.equal(traversalTarget - traversalStart, hiddenSeamDistance,
      `${format}: hidden seam has the same number of visible caret positions as the clean control`);
    assert.ok(await page.evaluate(() => window.caretAt("inline", 6)));
    let traversalHead = await head();
    for (let step = 1; step <= hiddenSeamDistance; step++) {
      const before = traversalHead;
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(before =>
        document.querySelector(".pm-paper").pmEditor.state.selection.head === before + 1, before);
      traversalHead = before + 1;
      assert.equal(await head(), traversalHead, `${format}: caret crosses visible seam one position at a time`);
    }
    assert.equal(await head(), traversalTarget, `${format}: arrow traversal reaches the next text without hidden stops`);

    await editor.click();
    await page.keyboard.press("Control+f");
    const search = page.locator("[data-pm-search]");
    const status = page.locator("[data-pm-search-status]");
    await search.fill("visible sentence");
    assert.equal(await status.getAttribute("data-search-matches"), "true");
    for (const token of ["hidden INLINE", "standalone HIDDEN"]) {
      await search.fill(token);
      assert.equal(await status.getAttribute("data-search-matches"), "false");
    }
    await page.keyboard.press("Escape");

    for (const word of ["inline", "after", "Last"]) {
      assert.ok(await page.evaluate(word => window.caretAt(word, 1), word));
      const head = () => page.evaluate(() => document.querySelector(".pm-paper").pmEditor.state.selection.head);
      const before = await head();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(before => document.querySelector(".pm-paper").pmEditor.state.selection.head === before + 1, before);
      assert.equal(await head(), before + 1);
      await page.keyboard.type("X");
      assert.equal(await page.evaluate(() => window.currentText()), source.replace(word, word.slice(0, 2) + "X" + word.slice(2)), format);
      await page.keyboard.press("Control+z");
      assert.equal(await page.evaluate(() => window.currentText()), source, format);
    }

    for (const action of ["copy", "cut"]) {
      const data = await page.evaluate(action => {
        const view = document.querySelector(".pm-paper").pmEditor;
        const { doc, selection } = view.state;
        view.dispatch(view.state.tr.setSelection(selection.constructor.create(doc, 1, doc.content.size - 1)));
        const clipboardData = new DataTransfer();
        const event = new ClipboardEvent(action, { bubbles: true, cancelable: true, clipboardData });
        view.dom.dispatchEvent(event);
        return ["text/plain", "text/html"].map(type => event.clipboardData.getData(type));
      }, action);
      for (const text of data) {
        assert.match(text, /Before inline/);
        assert.match(text, /Last visible sentence/);
        assert.doesNotMatch(text, /hidden INLINE|standalone HIDDEN/i, `${format} ${action}`);
      }
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: ${action} preserves hidden source`);
    }
    await page.locator(".pm-app-recovery").getByRole("button", {name: "Discard draft"}).click();
    assert.equal(await editor.textContent(), visibleText, `${format}: discard restores the original visible text`);
  }
}
