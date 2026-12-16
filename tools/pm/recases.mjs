import assert from "node:assert/strict";

const typst = `Before stays.\n\n#let callout(title: "Note", body) = block(\n  fill: luma(240),\n  inset: 8pt,\n  radius: 4pt,\n  width: 100%,\n)[*#title* #body]\n\n#callout[Remember to save.]\n#callout(title: "Warning")[Data is not backed up.]\n\nAfter stays.\n`;

async function replaceRawObject(page, selector, needle, replacement) {
  const object = page.locator(selector).filter({ hasText: needle }).first();
  await object.waitFor();
  await object.click();
  const dialog = page.locator(".pm-object-editor[open]");
  await dialog.waitFor();
  const input = dialog.locator("textarea");
  const source = await input.inputValue();
  assert(source.includes(needle), `source dialog contains ${needle}`);
  await input.fill(replacement === "" ? "" : source.replace(needle, replacement));
  await dialog.locator("button").first().click();
  await dialog.waitFor({ state: "detached" });
}

export async function runCases(page) {
  await page.evaluate(source => window.mountCustomPaper("typst", source), typst);
  const declared = page.locator('.pm-container[data-env="callout"]');
  await declared.first().waitFor();
  assert.equal(await declared.count(), 2, "both custom calls use the declared visual container");
  assert.equal(await page.evaluate(() => window.currentText()), typst);

  await replaceRawObject(page, ".pm-raw-frame", "#let callout", "");
  const withoutDeclaration = await page.evaluate(() => window.currentText());
  assert(!withoutDeclaration.includes("#let callout"), "the declaration deletion is committed to native source");
  assert(withoutDeclaration.includes("#callout[Remember to save.]"));
  assert(withoutDeclaration.includes('#callout(title: "Warning")[Data is not backed up.]'));
  await page.waitForFunction(() => document.querySelectorAll('.pm-container[data-env="callout"]').length === 0);
  assert(await page.locator(".pm-raw-frame").filter({ hasText: "#callout[Remember to save.]" }).count(), "unknown calls remain visible as source-owned raw objects");

  assert.equal(await page.evaluate(() => window.caretAt("After stays.")), true);
  const afterOffset = withoutDeclaration.indexOf("After stays.");
  assert.equal(await page.evaluate(() => window.editorComponent().caret()), afterOffset, "caret maps after the formerly declared calls");

  await page.waitForTimeout(1100); // Separate the two host undo groups.
  await page.keyboard.insertText("Next ");
  const afterTyping = withoutDeclaration.replace("After stays.", "Next After stays.");
  assert.equal(await page.evaluate(() => window.currentText()), afterTyping, "typing immediately after reparsing updates the correct native offset");
  assert.equal(await page.evaluate(() => window.editorComponent().caret()), afterOffset + "Next ".length);
  assert(await page.evaluate(() => !!document.activeElement?.closest(".pm-paper")), "focus remains in the visual paper after reconciliation");


  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, withoutDeclaration);
  assert.equal(await page.evaluate(() => window.editorComponent().caret()), afterOffset, "undoing the adjacent typing restores the mapped caret");

  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => window.currentText().includes("#let callout"));
  assert.equal(await page.evaluate(() => window.currentText()), typst, "undo restores the exact declaration and call sites");
  await page.waitForFunction(() => document.querySelectorAll('.pm-container[data-env="callout"]').length === 2);
  assert.equal(await page.evaluate(() => window.editorComponent().caret()), typst.indexOf("After stays."), "caret follows its native position when the declaration returns");

  const markdown = "[manual]: https://old.example.test/docs\n\nRead the [first][manual] and the [second][manual].\n";
  await page.evaluate(source => window.mountCustomPaper("markdown", source), markdown);
  const references = page.locator(".pm-content .pm-link");
  await page.waitForFunction(() => document.querySelectorAll(".pm-content .pm-link").length === 2);
  assert.deepEqual(await references.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-destination"))), [
    "https://old.example.test/docs", "https://old.example.test/docs",
  ]);
  await replaceRawObject(page, ".pm-raw-frame", "https://old.example.test/docs", "https://new.example.test/guide");
  const updated = await page.evaluate(() => window.currentText());
  assert.equal(updated, markdown.replace("https://old.example.test/docs", "https://new.example.test/guide"));
  await page.waitForFunction(() => [...document.querySelectorAll(".pm-content .pm-link")].every(node => node.getAttribute("data-destination") === "https://new.example.test/guide"));
  assert.deepEqual(await references.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-destination"))), [
    "https://new.example.test/guide", "https://new.example.test/guide",
  ]);
}
