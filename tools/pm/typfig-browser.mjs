import assert from "node:assert/strict";

const source = `- Results from the first sample.
  #figure(
    image("effects.svg", width: 50%),
    caption: [Original figure.],
  )
- The list item continues after the figure.
`;

const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

async function checkFigure(page, source) {
  await page.evaluate(value => window.mountCustomPaper("typst", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const list = editor.locator('section[data-env="typst-list-list"]');
  await list.waitFor({ state: "visible" });
  const figure = list.locator(":scope .pm-figure");
  await figure.waitFor({ state: "visible" });
  assert.equal(await editor.locator("li").count(), 0, "the Typst list is represented by its native container, not HTML list items");
  assert.equal(await list.locator(":scope > .pm-container-body > p").count(), 2,
    "the prose before and after the nested figure remain list children");

  const caption = figure.locator(".pm-caption p");
  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Caption");
  const directlyEdited = source.replace("Original figure.", "Original figure. Caption");
  await waitForSource(page, directlyEdited);
  assert.equal(await page.evaluate(() => window.currentText()), directlyEdited,
    "direct caption typing preserves the list item's indentation and native figure syntax");

  await figure.locator(":scope > .pm-frame-action").click();
  const dialog = page.locator("dialog.pm-frame-source-editor");
  await dialog.waitFor({ state: "visible" });
  const input = dialog.locator("textarea");
  const originalFigure = await input.inputValue();
  assert.match(originalFigure, /image\("effects\.svg", width: 50%\)/,
    "the source pencil edits the supported image figure body");
  await input.fill(originalFigure.replace("width: 50%", "width: 40%"));
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  const pencilEdited = directlyEdited.replace("width: 50%", "width: 40%");
  await waitForSource(page, pencilEdited);
  assert.equal(await page.evaluate(() => window.currentText()), pencilEdited,
    "the source pencil preserves surrounding item indentation and prose");

  await page.keyboard.press("Control+z");
  await waitForSource(page, directlyEdited);
  assert.equal(await page.evaluate(() => window.currentText()), directlyEdited,
    "undo restores the exact source after the direct caption edit");

  const tail = list.locator(":scope > .pm-container-body > p").last();
  await tail.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Still.");
  const finalSource = directlyEdited.replace(
    "The list item continues after the figure.",
    "The list item continues after the figure. Still.",
  );
  await waitForSource(page, finalSource);
  assert.equal(await page.evaluate(() => window.currentText()), finalSource,
    "another edit remains native and keeps the list item indentation");
  assert.equal(await list.locator(":scope .pm-figure").count(), 1,
    "the figure remains inside its Typst list container after all edits");
}

export async function checkTypfig(page) {
  await checkFigure(page, source);
  await checkFigure(page, source.replace("- The list item continues", "  The list item continues"));
  await checkContinuation(page);
}

async function checkContinuation(page) {
  const original = `- Results.
  #figure(image("effects.svg"), caption: [Figure.])
  Go.

After words.
`;
  const empty = original.replace("  Go.\n", "");
  const open = async value => {
    await page.evaluate(text => window.mountCustomPaper("typst", text), value);
    await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  };
  const caret = async (text, offset) => assert.equal(
    await page.evaluate(([value, at]) => window.caretAt(value, at), [text, offset]), true);
  const erase = async () => {
    await caret("Go.", 0);
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Backspace");
    await waitForSource(page, empty);
    assert.equal(await page.evaluate(() => {
      const { $head } = document.querySelector(".pm-paper").pmEditor.state.selection;
      return $head.parent.type.name === "paragraph" && !$head.parent.content.size;
    }), true, "empty continuation retains an editable row");
  };
  await open(original);
  await erase();
  await page.waitForTimeout(1100); // Separate host undo groups.
  await page.keyboard.type("Again.");
  await waitForSource(page, original.replace("Go.", "Again."));
  await page.keyboard.press("Control+z");
  await waitForSource(page, empty);
  await caret("After words.", 12);
  await page.keyboard.type("!");
  await waitForSource(page, empty.replace("After words.", "After words.!"));
  await open(empty.replace("After words.", "After words.!"));
  await caret("After words.!", 13);
  await page.keyboard.type("?");
  await waitForSource(page, empty.replace("After words.", "After words.!?"));

  for (const [from, to, moved] of [[0, 5, "After"], [5, 6, " "]]) {
    await open(original);
    await erase();
    await page.waitForTimeout(1100);
    await caret("After words.", from);
    for (let i = from; i < to; i++) await page.keyboard.press("Shift+ArrowRight");
    const points = await page.evaluate(([start, end]) => {
      const root = document.querySelector(".pm-paper .ProseMirror");
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (!node.textContent.includes("After words.")) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, end);
        const rect = range.getBoundingClientRect();
        const blank = [...root.querySelectorAll('section[data-env="typst-list-list"] > .pm-container-body > p')]
          .find(row => !row.textContent.trim()).getBoundingClientRect();
        return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2,
          targetX: blank.left + 4, targetY: (blank.top + blank.bottom) / 2 };
      }
    }, [from, to]);
    assert.ok(points, "drag source and empty continuation are visible");
    await page.mouse.move(points.x, points.y);
    await page.mouse.down();
    await page.mouse.move(points.targetX, points.targetY, { steps: 12 });
    await page.mouse.up();
    const expected = moved.trim()
      ? original.replace("Go.", moved).replace("After words.", " words.") : empty;
    await waitForSource(page, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected,
      moved.trim() ? "drag moves a word into the continuation" : "a space stays in its source paragraph");
  }
}
