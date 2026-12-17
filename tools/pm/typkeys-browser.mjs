import assert from "node:assert/strict";

const source = "- Outer item.\n  - Inner item.\n\nAfter.\n";
const typed = "two words 5*é";

const currentSource = page => page.evaluate(() => window.currentText());
const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

export async function checkTypkeys(page) {
  await page.evaluate(value => window.mountCustomPaper("typst", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  assert.equal(await currentSource(page), source, "nested Typst list mounts with exact native source");

  assert.equal(await page.evaluate(() => window.caretAt("Inner item.", 11)), true, "caret reaches the end of the nested list item");
  await page.keyboard.press("Enter");
  let nativeTyped = "";
  for (const character of typed) {
    await page.keyboard.type(character);
    nativeTyped += character === "*" ? "\\*" : character;
    const expected = `- Outer item.\n  - Inner item.\n  - ${nativeTyped}\n\nAfter.\n`;
    await waitForSource(page, expected);
    assert.equal(await currentSource(page), expected, `typing ${JSON.stringify(character)} keeps exact nested list source`);
  }

  const withNestedItem = `- Outer item.\n  - Inner item.\n  - two words 5\\*é\n\nAfter.\n`;
  assert.equal(await currentSource(page), withNestedItem, "word, escaped star, and accented character are natively preserved");
  await page.waitForTimeout(1100);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await waitForSource(page, withNestedItem);
  assert.equal(await currentSource(page), withNestedItem, "double Enter exits the nested list without rewriting its source");

  await page.keyboard.type("Outside");
  const outsideParagraph = "- Outer item.\n  - Inner item.\n  - two words 5\\*é\n\nOutside\n\nAfter.\n";
  await waitForSource(page, outsideParagraph);
  assert.equal(await currentSource(page), outsideParagraph, "double Enter leaves a top-level paragraph separated from the list and following prose");
  await page.keyboard.press("Control+z");
  await waitForSource(page, withNestedItem);
  assert.equal(await currentSource(page), withNestedItem, "undo removes the outside paragraph text and preserves the exact nested list source");

  assert.equal(await page.evaluate(() => window.caretAt("After.", 6)), true, "caret reaches prose outside the list");
  await page.keyboard.type(" Later");
  const elsewhere = withNestedItem.replace("After.", "After. Later");
  await waitForSource(page, elsewhere);
  assert.equal(await currentSource(page), elsewhere, "editing elsewhere remains source-exact after list exit undo");
  await page.keyboard.press("Control+z");
  await waitForSource(page, withNestedItem);
  assert.equal(await currentSource(page), withNestedItem, "undo of the outside edit leaves the nested item intact");

  const markerCase = "- Outer item.\n  - Inner item.\n\nAfter.\n";
  await page.evaluate(value => window.mountCustomPaper("typst", value), markerCase);
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.caretAt("Inner item.", 11)), true, "caret reaches the end of the nested item for marker spacing case");
  await page.keyboard.press("Enter");
  await page.keyboard.type("T");
  const temporary = "- Outer item.\n  - Inner item.\n  - T\n\nAfter.\n";
  await waitForSource(page, temporary);
  assert.equal(await currentSource(page), temporary, "a new nested list item is inserted above the following paragraph");
  await page.keyboard.press("Backspace");
  const emptyRow = temporary.replace("- T\n", "- \n");
  await waitForSource(page, emptyRow);
  assert.equal(await currentSource(page), emptyRow, "Backspace clears the temporary character and keeps the row marker");
  for (const character of " New") await page.keyboard.type(character);
  const spacedNew = "- Outer item.\n  - Inner item.\n  -  New\n\nAfter.\n";
  await waitForSource(page, spacedNew);
  assert.equal(await currentSource(page), spacedNew, "typed leading space stays after the list marker and New remains above After");
  assert.equal(await page.evaluate(() => window.caretAt("After.", 6)), true, "caret reaches the following paragraph after the nested item edit");
  await page.keyboard.type(" Later");
  const editedAfter = "- Outer item.\n  - Inner item.\n  -  New\n\nAfter. Later\n";
  await waitForSource(page, editedAfter);
  assert.equal(await currentSource(page), editedAfter, "the paragraph after the list remains editable with exact nested source");
}

export async function checkTypstMiddleRow(page) {
  const original = "- Alpha\n  - Omega\n\nAfter.";
  await page.evaluate(value => window.mountCustomPaper("typst", value), original);
  await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.caretAt("Alpha", 5)), true);
  await page.keyboard.press("Enter");
  await page.keyboard.type(" New");
  assert.equal(await currentSource(page), "- Alpha\n-  New\n  - Omega\n\nAfter.", "leading space keeps the caret in the inserted row");
}
