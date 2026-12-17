import assert from "node:assert/strict";

const row = (left, right) => `| ${left.padEnd(15)}| ${right.padEnd(15)}|`;
const grid = (aligned, { left = "Left", right = "Right", a = "a", b = "b" } = {}) => [
  "+----------------+----------------+",
  row(left, right),
  aligned ? "+:===============+===============:+" : "+================+================+",
  row(a, b),
  "+----------------+----------------+",
].join("\n");
const manuscript = body => `Before stays.\n\n${body}\n\nAfter stays.\n`;
const waitSource = (page, source) => page.waitForFunction(value => window.currentText() === value, source);

/** Chromium IME commits keep fixed-width source columns and subsequent edits aligned. */
export async function checkGridComposition(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const sourceIs = async (expected, message) => {
    await waitSource(page, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected, message);
  };
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    await waitSource(page, source);
  };
  const endOfCell = async label => {
    await editor.locator("th, td").filter({ hasText: new RegExp(`^${label}$`) }).click();
    await page.keyboard.press("End");
  };

  for (const format of ["markdown", "quarto"]) {
    for (const aligned of [true, false]) {
      // Removing a footnote atom inside strong text must leave the live caret
      // between the style delimiters, in this same cell.
      {
        const context = `${format}, ${aligned ? "aligned" : "plain"} grid footnote`;
        const original = manuscript(grid(aligned, { a: "**a[^1]**" }));
        const afterDelete = text => aligned
          ? manuscript(grid(true, { a: text }))
          : manuscript(grid(false, { a: "" }).replace(`|${" ".repeat(16)}|`, `| ${text.padEnd(11)}|`));
        await mount(format, original);
        const cell = editor.locator("td").first();
        await cell.click();
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Backspace");
        const deleted = afterDelete("**a**");
        await sourceIs(deleted, `${context}: only the native footnote mark is removed`);
        await page.waitForTimeout(1100);
        await page.keyboard.type("y");
        const typed = afterDelete("**ay**");
        await sourceIs(typed, `${context}: typing remains strong and in the original cell`);
        assert.equal(await cell.locator("strong").textContent(), "ay", `${context}: visible style and cell agree`);
        await page.keyboard.press("Control+z");
        await sourceIs(deleted, `${context}: undo typing restores the empty mark position`);
        await page.keyboard.press("Control+z");
        await sourceIs(original, `${context}: undo deletion restores the footnote and original padding`);
        await mount(format, typed);
        await sourceIs(typed, `${context}: reopening preserves exact native source`);
      }
      for (const [key, label] of [["left", "Left"], ["right", "Right"], ["a", "a"], ["b", "b"]]) {
        const context = `${format}, ${aligned ? "aligned" : "plain"} grid, ${key} cell`;
        const original = manuscript(grid(aligned));
        await mount(format, original);
        await endOfCell(label);
        const cdp = await page.context().newCDPSession(page);
        const cells = { [key]: label + "仮名" };
        const composed = manuscript(grid(aligned, cells));
        try {
          await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
          assert.equal(await page.evaluate(() => window.currentText()), original, `${context}: provisional text remains local`);
          await cdp.send("Input.imeSetComposition", { text: "かりな", selectionStart: 3, selectionEnd: 3 });
          assert.equal(await page.evaluate(() => window.currentText()), original, `${context}: revised provisional text remains local`);
          await cdp.send("Input.insertText", { text: "仮名" });
          await sourceIs(composed, `${context}: composition preserves exact borders and column padding`);
        } finally {
          await cdp.detach();
        }

        // Continue at the live IME caret: padding must not become typed content.
        await page.keyboard.type("!");
        cells[key] += "!";
        await sourceIs(manuscript(grid(aligned, cells)), `${context}: typing after composition uses the live cell`);

        // A later edit in the other column must use its updated source offsets.
        const otherKey = key === "b" ? "a" : "b";
        const otherLabel = otherKey;
        await endOfCell(otherLabel);
        await page.keyboard.type("?");
        cells[otherKey] = otherLabel + "?";
        const finalSource = manuscript(grid(aligned, cells));
        await sourceIs(finalSource, `${context}: another cell remains editable`);
        await mount(format, finalSource);
        await sourceIs(finalSource, `${context}: composed source reopens exactly`);
      }
    }
  }
}
