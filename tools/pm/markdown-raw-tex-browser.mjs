import assert from "node:assert/strict";

const logo = String.raw`\LaTeX{}`;
const line = `Typeset with ${logo} and enjoy.`;
const manuscript = body => `Before stays.\n\n${body}\n\nAfter stays.\n`;
const waitSource = (page, source) => page.waitForFunction(value => window.currentText() === value, source);

export async function checkRawTex(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  for (const format of ["markdown", "quarto"]) {
    const mount = async source => {
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await editor.waitFor({ state: "visible" });
      await waitSource(page, source);
    };
    const reopen = async source => {
      await mount(source);
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: reopen preserves native source`);
    };
    const selectRange = async () => {
      await editor.locator("p").filter({ hasText: /^Typeset / }).click();
      await page.keyboard.press("Home");
      for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
      // Five letters/spaces, one source atom, then four letters/spaces.
      for (let i = 0; i < 10; i++) await page.keyboard.press("Shift+ArrowRight");
    };
    const later = async expected => {
      await editor.locator("p").filter({ hasText: /^After stays\.$/ }).click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Updated.");
      const updated = expected.replace("After stays.", "After stays. Updated.");
      await waitSource(page, updated);
      await reopen(updated);
    };

    await mount(manuscript(line));
    await editor.locator("p").filter({ hasText: /^Typeset / }).click();
    await page.keyboard.press("Home");
    for (let i = 0; i < 13; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.type("x");
    const beside = manuscript(line.replace(logo, `x${logo}`));
    await waitSource(page, beside);
    await page.keyboard.press("Control+z");
    await waitSource(page, manuscript(line));
    await later(manuscript(line));

    for (const action of ["enter", "paste", "bold"]) {
      await mount(manuscript(line));
      await selectRange();
      await page.waitForFunction(() => { const [a, b] = window.selectionRange(); return b - a === 10; });
      let body;
      if (action === "enter") {
        await page.keyboard.press("Enter");
        body = "Typeset \n\n enjoy.";
      } else if (action === "paste") {
        await editor.evaluate(element => {
          const data = new DataTransfer();
          data.setData("text/plain", "One *x*\ntwo");
          data.setData("text/html", "<p>One *x*</p><p>two</p>");
          const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
          if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
          element.dispatchEvent(event);
        });
        body = String.raw`Typeset One \*x\*` + "\n\ntwo enjoy.";
      } else {
        await page.keyboard.press("Control+b");
        body = `Typeset **with ${logo} and** enjoy.`;
      }
      const expected = manuscript(body);
      await waitSource(page, expected);
      await page.keyboard.press("Control+z");
      await waitSource(page, manuscript(line));
      await reopen(expected);
      await later(expected);
    }

    const declaration = String.raw`\newcommand{\R}{\mathbb{R}}`;
    await mount(manuscript(`x${declaration}`));
    await editor.locator("p").filter({ hasText: /^x\\newcommand/ }).click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Delete");
    const declared = manuscript(declaration);
    await waitSource(page, declared);
    await later(declared);
    await mount(manuscript(`x${declaration}`));
    await editor.locator("p").filter({ hasText: /^x\\newcommand/ }).click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Delete");
    await waitSource(page, declared);
    await page.keyboard.press("Control+z");
    await waitSource(page, manuscript(`x${declaration}`));
    await reopen(declared);
  }
}
