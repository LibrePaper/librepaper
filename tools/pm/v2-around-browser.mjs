import assert from "node:assert/strict";

/** Standalone tools/pm/v2.html, already loaded by the browser harness. */
export async function checkV2Around(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
  const block = ".pmv2-rendered-display", inline = ".pmv2-rendered-math:not(.pmv2-rendered-display)";
  const mount = async (format, source, formulas) => {
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await page.waitForFunction(count => document.querySelectorAll(".pmv2-rendered-math").length === count, formulas);
  };
  const sourceIs = async (expected, label) => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected)
      .catch(() => { /* The assertion below shows the difference. */ });
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected, label);
  };
  const press = key => page.keyboard.press(key);
  const select = offset => page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset);
  const tabTo = async (selector, label) => {
    await select(0);
    for (let count = 0; count < 20; count++) {
      await press("Tab");
      if (await page.evaluate(value => document.activeElement?.matches(value), selector)) return;
    }
    assert.fail(`${label}: Tab did not reach ${selector}`);
  };
  // A real arrow key moves from the paragraph beside the block onto the block.
  const arrowTo = async (offset, key, label) => {
    await select(offset);
    await press(key);
    assert.equal(await page.evaluate(() => window.pmV2Demo.editor.view.state.selection.node?.type.name), "opaque", `${label}: ${key} selects the block`);
  };
  const undo = async (count, expected, label) => {
    for (let index = 0; index < count; index++) await press(`${modifier}+z`);
    await sourceIs(expected, label);
  };
  const opened = async (expected, label) => {
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), expected, label);
    await dialog.locator('[data-pmv2-object="cancel"]').click();
    await dialog.waitFor({ state: "hidden" });
  };

  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const display = format === "typst" ? "$ y^2 $" : "$$y^2$$";
    const original = `See $x^2$ here.\n\n${display}\n\nAfter.`;
    const after = `See $x^2$ here.\n\n${display}\n\n\n\nAfter.`, before = `See $x^2$ here.\n\n\n\n${display}\n\nAfter.`;
    const above = original.indexOf("\n"), below = original.indexOf("After.");
    await mount(format, original, 2);

    await arrowTo(above, "ArrowDown", format);
    await press("Enter");
    await sourceIs(after, `${format}: Enter adds a paragraph after the selected block`);
    assert.equal(await dialog.isVisible(), false, `${format}: Enter on the selected block leaves the source closed`);
    await page.keyboard.type("New");
    await sourceIs(`See $x^2$ here.\n\n${display}\n\nNew\n\nAfter.`, `${format}: typing starts in the new paragraph`);
    assert.deepEqual(await page.locator(".pmv2-content > p").evaluateAll(nodes => nodes.slice(1).map(node => node.textContent)),
      ["New", "After."], `${format}: one new paragraph`);
    await undo(3, after, `${format}: undo the typing`);
    await undo(1, original, `${format}: the paragraph is its own undo step`);

    await arrowTo(below, "ArrowUp", format);
    await press("Shift+Enter");
    await sourceIs(before, `${format}: Shift+Enter adds a paragraph before the selected block`);
    await page.keyboard.type("N");
    await sourceIs(`See $x^2$ here.\n\nN\n\n${display}\n\nAfter.`, `${format}: typing starts before the block`);
    await undo(2, original, `${format}: undo before the block`);

    for (const key of ["Enter", "Space"]) {
      await tabTo(block, format);
      await press(key);
      await opened(display, `${format}: ${key} on the focused button opens the source`);
      await sourceIs(original, `${format}: ${key} on the focused button adds nothing`);
      await press("Enter");
      await sourceIs(after, `${format}: after closing the source the block is selected`);
      await undo(1, original, `${format}: undo after closing the source`);
    }
    await page.locator(block).click();
    await opened(display, `${format}: click opens the source`);
    await press("Shift+Enter");
    await sourceIs(before, `${format}: Shift+Enter after a click and Cancel`);
    await undo(1, original, `${format}: undo after a click`);

    await tabTo(inline, format);
    await press("Enter");
    await opened("$x^2$", `${format}: Enter opens an inline object`);
    await sourceIs(original, `${format}: an inline object adds nothing`);
  }

  const wrap = body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const complete = wrap("Before.\n\n$$y^2$$\n\nAfter.");
  await mount("latex", complete, 1);
  await arrowTo(complete.indexOf("Before.") + 7, "ArrowDown", "LaTeX body");
  await press("Enter");
  await page.keyboard.type("New");
  await sourceIs(wrap("Before.\n\n$$y^2$$\n\nNew\n\nAfter."), "LaTeX body: a paragraph after the block");
  await undo(4, complete, "LaTeX body: undo");
  await select(complete.indexOf("After.") + 6);
  await press("Enter");
  await page.keyboard.type("End");
  await sourceIs(wrap("Before.\n\n$$y^2$$\n\nAfter.\n\nEnd"), "LaTeX body: Enter before the end of the document");
  assert.deepEqual(await page.locator(".pmv2-content section > p").allTextContents(), ["Before.", "After.", "End"]);

  const edges = wrap("First prose.\n\nMiddle prose.\n\nLast prose.\n\n\\begin{verbatim}\nprotected tail\n\\end{verbatim}");
  for (const [key, word, offset] of [[`${modifier}+Home`, "First prose.", 0], [`${modifier}+End`, "Last prose.", "Last prose.".length]]) {
    await mount("latex", edges, 0);
    await select(edges.indexOf("Middle prose.") + 4);
    await press(key);
    assert.deepEqual(await page.evaluate(() => {
      const selection = window.pmV2Demo.editor.view.state.selection;
      return { empty: selection.empty, text: selection.$head.parent.textContent, offset: selection.$head.parentOffset };
    }), { empty: true, text: word, offset }, `LaTeX: ${key} lands in prose past protected document edges`);
    await page.keyboard.type("X");
    const at = edges.indexOf(word) + offset;
    await sourceIs(edges.slice(0, at) + "X" + edges.slice(at), `LaTeX: ${key} typing preserves preamble and protected tail`);
    await undo(1, edges, `LaTeX: ${key} typing undo preserves exact source`);
  }

  for (const [format, comment] of [["latex", "% note"], ["typst", "// note"], ["markdown", "<!-- note -->"], ["quarto", "<!-- note -->"]]) {
    await mount(format, comment, 0);
    await select(0);
    await sourceIs(comment, `${format}: opening a file with only a comment writes nothing`);
    await page.keyboard.type("Text");
    await sourceIs(`${comment}\n\nText`, `${format}: text lands below the comment`);
    await undo(4, comment, `${format}: undo restores the comment file`);
  }
}
