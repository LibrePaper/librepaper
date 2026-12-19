import assert from "node:assert/strict";

const styles = {
  latex: [text => `\\textbf{${text}}`, text => `\\emph{${text}}`],
  typst: [text => `*${text}*`, text => `_${text}_`],
  markdown: [text => `**${text}**`, text => `_${text}_`],
  quarto: [text => `**${text}**`, text => `_${text}_`],
  org: [text => `*${text}*`, text => `/${text}/`],
};

export async function checkWritingSelections(page) {
  const content = page.locator(".pmv2-content");
  for (const [format, [bold, emphasis]] of Object.entries(styles)) {
    const mount = async source => {
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await content.waitFor({ state: "visible" });
    };
    const select = (from, to = from) => page.evaluate(({ from, to }) =>
      window.editorComponent().selectIn(window.activeFile(), from, to), { from, to });
    const sourceIs = async (expected, label) => {
      assert.equal(await page.evaluate(() => window.currentText()), expected, `${format}: ${label}`);
    };
    const undo = async source => {
      await page.keyboard.press("ControlOrMeta+z");
      await sourceIs(source, "undo restores exact native source");
    };

    const marked = `Before ${bold("bold")} after.`;
    await mount(marked);
    await select(marked.indexOf("bold") + 2);
    // Two visible letters and one space reach the first unstyled word.
    for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowRight");
    await page.keyboard.insertText("X");
    await sourceIs(marked.replace("after", "Xafter"), "the caret crosses the closing delimiter in visible steps");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["bold"]);
    await undo(marked);

    const mixed = `Alpha ${bold("boldword")} end.`;
    await mount(mixed);
    await select(mixed.indexOf("pha"), mixed.indexOf("word"));
    await page.keyboard.insertText("X ");
    await sourceIs(`AlX ${bold("word")} end.`, "typing replaces a mixed partial selection");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["word"]);
    await undo(mixed);

    const paragraphs = `Alpha ${bold("bold words")} end.\n\nSecond ${emphasis("styled")} after.`;
    await mount(paragraphs);
    await select(paragraphs.indexOf(" after."), paragraphs.indexOf(" words"));
    await page.keyboard.press("Backspace");
    await sourceIs(`Alpha ${bold("bold")} after.`, "deleting across styled paragraphs joins the surviving text");
    assert.deepEqual(await content.locator("p").allTextContents(), ["Alpha bold after."]);
    await undo(paragraphs);

    const passage = `Before Alpha ${bold("boldword")} end.\n\nPaste here.`;
    await mount(passage);
    await select(passage.indexOf("Alpha"), passage.indexOf("word"));
    await page.keyboard.press("ControlOrMeta+x");
    const cut = `Before ${bold("word")} end.\n\nPaste here.`;
    await sourceIs(cut, "cut removes only the mixed partial selection");
    const target = cut.indexOf("here");
    await select(target, target + 4);
    await page.keyboard.press("ControlOrMeta+v");
    await sourceIs(cut.replace("here", `Alpha ${bold("bold")}`), "pasting retains bold on just the selected text");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["word", "bold"]);
    await undo(cut);
    await undo(passage);

    const nested = `Before ${bold(`outer ${emphasis("inner")} tail`)} after.`;
    await mount(nested);
    assert.deepEqual(await content.locator("strong em").allTextContents(), ["inner"]);
    await select(nested.indexOf("inner") + "inner".length);
    await page.keyboard.press("ControlOrMeta+i");
    await page.keyboard.insertText(" next");
    await sourceIs(nested.replace(" tail", " next tail"), "exiting inner emphasis keeps the outer bold");
    assert.deepEqual(await content.locator("strong em").allTextContents(), ["inner"]);
    assert.deepEqual(await content.locator("strong").allTextContents(), ["outer inner next tail"]);
    await undo(nested);
    await select(nested.indexOf("inner") + "inner".length);
    for (let step = 0; step < " tail ".length; step++) await page.keyboard.press("ArrowRight");
    await page.keyboard.type("X");
    await sourceIs(nested.replace(" after.", " Xafter."), "typing after leaving nested styling stays plain");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["outer inner tail"]);
    await undo(nested);

    if (format === "markdown") {
      const final = "Last paragraph.";
      await mount(final);
      await select(final.length);
      await page.keyboard.press("Enter");
      await sourceIs(final + "\n\n", "Enter opens an empty paragraph at the document end");
      const { anchor, head } = await page.evaluate(() => window.editorComponent().activeSelection());
      assert.deepEqual([anchor, head], [final.length + 2, final.length + 2]);
      await page.keyboard.press("Backspace");
      await sourceIs(final, "Backspace removes the empty paragraph at the document end");
    }

    if (format === "latex") {
      const heading = "\\section{Heading}\n\nFirst paragraph.";
      await mount(heading);
      await content.getByRole("heading", { name: "Heading" }).click();
      const titleStart = heading.indexOf("Heading"), titleEnd = titleStart + "Heading".length;
      const { head } = await page.evaluate(() => window.editorComponent().activeSelection());
      assert.ok(head >= titleStart && head <= titleEnd, "clicking the rendered heading places the source caret in its title");
      await select(titleStart, titleEnd);
      await page.keyboard.insertText("Revised");
      await sourceIs(heading.replace("Heading", "Revised"), "editing the heading preserves the following paragraph boundary");
      assert.deepEqual(await content.locator("p").allTextContents(), ["First paragraph."]);
      await undo(heading);

      const adjacent = ["Before paragraph.", "\\begin{equation}", "x^2", "\\end{equation}", "After paragraph."].join("\n");
      await mount(adjacent);
      assert.deepEqual(await content.locator(":scope > p").allTextContents(), ["Before paragraph.", "After paragraph."]);
      for (const word of ["Before", "After"]) {
        await select(adjacent.indexOf(word) + word.length);
        await page.keyboard.insertText(" edited");
        await sourceIs(adjacent.replace(word, `${word} edited`), "editing next to the equation preserves its source and surrounding seams");
        await undo(adjacent);
      }
    }
  }

  const wrapped = Array.from({ length: 45 }, () => "Wrapped words").join(" ") + ".";
  await page.evaluate(source => window.mountCustomPaper("markdown", source), wrapped);
  await content.waitFor({ state: "visible" });
  const point = await content.evaluate(element => {
    const paragraph = element.querySelector("p");
    const text = paragraph.firstChild;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const first = range.getBoundingClientRect();
    let last = first;
    let rowEnd = 1;
    for (let offset = 1; offset < text.length; offset++) {
      if (text.data[offset] === " ") continue;
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      const next = range.getBoundingClientRect();
      if (next.top > first.bottom && next.width > 0) {
        const right = Math.min(element.getBoundingClientRect().right, window.innerWidth);
        const x = (last.right + right) / 2;
        const y = (last.top + last.bottom) / 2;
        return {
          word: { offset, x: next.left + next.width / 4, y: (next.top + next.bottom) / 2 },
          margin: x > last.right && element.contains(document.elementFromPoint(x, y)) ? { x, y, rowEnd, nextStart: offset } : null,
        };
      }
      last = next;
      rowEnd = offset + 1;
    }
    return null;
  });
  assert.ok(point, "the paragraph wraps across rendered rows");
  const { word, margin } = point;
  await page.mouse.click(word.x, word.y);
  await page.keyboard.insertText("X");
  assert.equal(await page.evaluate(() => window.currentText()), wrapped.slice(0, word.offset) + "X" + wrapped.slice(word.offset));
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await page.evaluate(() => window.currentText()), wrapped);

  assert.ok(margin, "the first row has a point past its rendered text inside the editor");
  await page.evaluate(() => window.editorComponent().selectIn(window.activeFile(), 0, 0));
  const beforeClick = await page.evaluate(() => window.editorComponent().activeSelection());
  assert.deepEqual([beforeClick.anchor, beforeClick.head], [0, 0], "the caret starts away from the wrap boundary");
  await page.mouse.click(margin.x, margin.y);
  const { anchor, head } = await page.evaluate(() => window.editorComponent().activeSelection());
  assert.equal(anchor, head, "clicking past the row collapses the selection");
  assert.ok(head >= margin.rowEnd && head <= margin.nextStart, "the caret lands at the clicked row's wrap boundary");
  await page.keyboard.insertText("X");
  assert.equal(await page.evaluate(() => window.currentText()), wrapped.slice(0, head) + "X" + wrapped.slice(head));
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await page.evaluate(() => window.currentText()), wrapped);
}
