import assert from "node:assert/strict";

const source = `- Results from the first sample.
  #figure(
    image("effects.svg", width: 50%),
    caption: [Original figure.],
  )
- The list item continues after the figure.
`;

const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

export async function checkTypfig(page) {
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
