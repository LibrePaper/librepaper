import assert from "node:assert/strict";

export async function checkV2TableNavigation(page) {
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
    await page.locator(".pmv2-content table").waitFor({ state: "visible" });
  };
  const select = (source, text) => page.evaluate(offset => {
    window.editorComponent().selectIn(window.activeFile(), offset, offset);
    document.querySelector(".pm-paper").pmV2.view.focus();
  }, source.indexOf(text));
  const press = async (key, text, handled) => {
    await page.evaluate(() => {
      window.addEventListener("keydown", function recordTab(event) {
        if (event.key !== "Tab") return;
        window.v2TableTabHandled = event.defaultPrevented;
        window.removeEventListener("keydown", recordTab);
      });
    });
    await page.keyboard.press(key);
    const result = await page.evaluate(() => {
      const { $head } = document.querySelector(".pm-paper").pmV2.view.state.selection;
      const result = { text: $head.parent.textContent, offset: $head.parentOffset, handled: window.v2TableTabHandled };
      delete window.v2TableTabHandled;
      return result;
    });
    assert.deepEqual(result, { text, offset: 0, handled }, key);
  };

  const source = "Before the table.\n\n#table(columns: 2, [First], [$x$], [Next], [Last])\n\nAfter the table.";
  await mount("typst", source);
  const cells = page.locator(".pmv2-content td, .pmv2-content th");
  assert.equal(await cells.count(), 4);
  assert.equal(await cells.nth(1).locator(".pmv2-opaque").count(), 1);

  await select(source, "First");
  await press("Tab", "Next", true);
  await press("Tab", "Last", true);
  await press("Shift+Tab", "Next", true);
  await press("Shift+Tab", "First", true);
  await press("Shift+Tab", "First", false);
  await select(source, "Last");
  await press("Tab", "Last", false);
  await select(source, "Before the table.");
  await press("Tab", "Before the table.", false);
  assert.equal(await page.evaluate(() => window.currentText()), source);

  const pipe = "| First | | Last |\n| --- | --- | --- |\n| One | Two | Three |";
  const tabular = String.raw`\begin{tabular}{lll}
First & & Last \\
\end{tabular}`;
  for (const [format, table] of [["markdown", pipe], ["quarto", pipe], ["latex", tabular], ["org", "| First | | Last |\n| One | Two | Three |"]]) {
    await mount(format, table);
    await select(table, "First");
    await press("Tab", "", true);
    await press("Tab", "Last", true);
    await press("Shift+Tab", "", true);
    await press("Shift+Tab", "First", true);
    assert.equal(await page.evaluate(() => window.currentText()), table, format);
  }
}
