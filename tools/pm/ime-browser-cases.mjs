import assert from "node:assert/strict";

export async function checkImeComposition(page) {
  const source = "Earlier prose.\n\nText here.";
  const expected = "Other Earlier prose.\n\nText 仮名here.";
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const editor = page.locator(".ProseMirror");
    await editor.waitFor();
    assert.equal(await page.evaluate(() => window.caretAt("Text here.", 5)), true, `${format} caret is placed at the composition point`);
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format} provisional composition is not shared`);
      await page.evaluate(() => window.remoteInsert("Other ", 0));
      await cdp.send("Input.insertText", { text: "仮名" });
      await page.waitForFunction(value => window.currentText() === value, expected);
      assert.equal(await page.evaluate(() => window.currentText()), expected, `${format} composition replaces provisional text and rebases over the remote insertion`);
      await editor.focus();
      await page.keyboard.press("Control+z");
      await page.waitForFunction(value => window.currentText() === value, "Other " + source);
      assert.equal(await page.evaluate(() => window.currentText()), "Other " + source, `${format} undo removes the local composition and keeps remote text`);
    } finally {
      await cdp.detach();
    }
  }

  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const editor = page.locator(".ProseMirror");
    await editor.waitFor();
    assert.equal(await page.evaluate(() => window.caretAt("Text here.", 5)), true, `${format}: caret reaches deletion target`);
    const cdp = await page.context().newCDPSession(page);
    const deleted = "Earlier prose.\n\n";
    const continued = "Earlier prose. Continued.\n\n";
    const recovery = page.locator(".pm-app-recovery textarea");
    try {
      await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: preedit stays local before remote deletion`);
      await page.evaluate(() => window.remoteDelete(16, 26));
      await cdp.send("Input.insertText", { text: "仮名" });
      await page.waitForFunction(value => window.currentText() === value, deleted);
      assert.equal(await page.evaluate(() => window.currentText()), deleted, `${format}: remote deletion wins over the removed composition owner`);
      await recovery.waitFor({ state: "visible" });
      assert.equal(await recovery.inputValue(), "仮名", `${format}: completed conflicting input remains recoverable`);

      assert.equal(await page.evaluate(() => window.caretAt("Earlier prose.", "Earlier prose.".length)), true, `${format}: surviving paragraph stays editable`);
      await page.keyboard.type(" Continued.");
      await page.waitForFunction(value => window.currentText() === value, continued);
      assert.equal(await page.evaluate(() => window.currentText()), continued, `${format}: continuation changes only surviving prose`);
      await page.keyboard.press("Control+z");
      await page.waitForFunction(value => window.currentText() === value, deleted);
      assert.equal(await page.evaluate(() => window.currentText()), deleted, `${format}: local undo preserves remote target deletion`);
      assert.equal(await recovery.inputValue(), "仮名", `${format}: undo does not discard conflicted composition recovery`);
      assert.equal((await editor.textContent()).includes("Text here."), false, `${format}: undo never resurrects the remotely removed owner`);
    } finally {
      await cdp.detach();
    }
  }

  await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format: "markdown", source });
  const cancelEditor = page.locator(".ProseMirror");
  await cancelEditor.waitFor();
  assert.equal(await page.evaluate(() => window.caretAt("Text here.", 5)), true);
  const cancelCdp = await page.context().newCDPSession(page);
  try {
    await cancelCdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
    await cancelCdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await page.waitForFunction(() => !document.querySelector(".ProseMirror").textContent.includes("かな"));
    assert.equal(await page.evaluate(() => window.currentText()), source, "cancelling an IME composition does not publish its provisional text");
  } finally {
    await cancelCdp.detach();
  }

}

/** Portable DOM composition-event coverage for Chromium, Firefox, and WebKit. */
export async function checkPortableComposition(page) {
  const source = "Earlier prose.\n\nText here.";
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const editor = page.locator(".ProseMirror");
    await editor.waitFor();
    assert.equal(await page.evaluate(() => window.caretAt("Text here.", 5)), true, `${format} caret is placed before portable composition`);
    await editor.evaluate(element => {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      element.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "仮名" }));
      element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "仮名" }));
    });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} synthetic composition does not leak provisional text`);
    await page.keyboard.type("followup");
    const edited = source.replace("Text here.", "Text followuphere.");
    await page.waitForFunction(value => window.currentText() === value, edited);
    assert.equal(await page.evaluate(() => window.currentText()), edited, `${format} typing after composition maps to exact native source`);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(value => window.currentText() === value, source);
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} undo restores source after composition follow-up`);
  }
}
