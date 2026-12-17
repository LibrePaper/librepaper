import assert from "node:assert/strict";

/** Leaving an empty item preserves a following whitespace-only line byte for byte. */
export async function checkListSpaces(page) {
  const text = () => page.evaluate(() => window.currentText());
  const caret = async (needle, offset) => assert.equal(
    await page.evaluate(([value, at]) => window.caretAt(value, at), [needle, offset]), true,
  );
  for (const format of ["markdown", "quarto"]) {
    const source = "- One\n- Two\n  \nThird";
    const open = async value => {
      await page.evaluate(([name, content]) => window.mountCustomPaper(name, content, "default"), [format, value]);
      await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
      assert.equal(await text(), value, `${format}: opening preserves exact source`);
    };
    await open(source);
    await caret("Two", 3);
    for (let n = 0; n < 3; n++) await page.keyboard.press("Backspace");
    const empty = "- One\n- \n  \nThird";
    assert.equal(await text(), empty, `${format}: deleting item text retains two spaces`);
    await caret("Third", 5);
    await page.keyboard.type("?");
    assert.equal(await text(), empty.replace("Third", "Third?"));
    await page.locator(".pm-paper .ProseMirror li p").filter({ hasNotText: /\S/ }).click();
    await page.keyboard.press("Enter");
    assert.equal(await text(), empty.replace("Third", "Third?"), `${format}: leaving an empty item does not rewrite source`);
    await page.keyboard.type("New");
    const written = "- One\n\nNew\n  \nThird?";
    assert.equal(await text(), written, `${format}: prose after list retains two spaces`);
    await page.waitForTimeout(1100); // Separate the host undo groups.
    await caret("Third?", 6);
    await page.keyboard.type("!");
    assert.equal(await text(), written + "!");
    await page.keyboard.press("Control+z");
    assert.equal(await text(), written, `${format}: undo preserves the whitespace-only line`);
    await open(written);
    await page.waitForTimeout(1100); // Separate the host undo groups.
    await caret("Third?", 6);
    await page.keyboard.type("X");
    assert.equal(await text(), written + "X", `${format}: editing after reopening preserves two spaces`);
  }
}
