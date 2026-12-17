import assert from "node:assert/strict";

/** Chromium CDP composition; standalone V2 page is already loaded. */
export async function checkV2Ime(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const cdp = await page.context().newCDPSession(page);
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
    assert.equal(await page.locator(".pmv2-content p").first().textContent(), expected);
  };
  const mount = async format => {
    await page.evaluate(format => {
      window.pmV2Demo.mount(format, "Before after.");
      window.pmV2Demo.editor.selectSource(7);
      window.v2ImeEvents = [];
      for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
        document.querySelector(".pmv2-content").addEventListener(type, event => window.v2ImeEvents.push({ type, data: event.data }));
      }
    }, format);
  };
  try {
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      // A real collapsed mid-word input must take the guarded path once.
      await mount(format);
      await page.evaluate(() => {
        window.pmV2Demo.editor.selectSource(3);
        window.v2OrdinaryEvents = [];
        const root = document.querySelector(".pmv2-content");
        for (const type of ["beforeinput", "input"]) root.addEventListener(type, event => {
          window.v2OrdinaryEvents.push({ type, inputType: event.inputType, data: event.data, prevented: event.defaultPrevented });
        });
      });
      await page.keyboard.type("x");
      await sourceIs("Befxore after.");
      assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, 4);
      const ordinary = await page.evaluate(() => window.v2OrdinaryEvents);
      assert.deepEqual(ordinary, [{ type: "beforeinput", inputType: "insertText", data: "x", prevented: true }], `${format}: guarded input once`);
      const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs("Before after.");
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs("Before after.");

      for (const variant of ["noncancelable", "composing", "replacement", "nonmatching", "missing", "noncollapsed"]) {
        await mount(format);
        const result = await page.evaluate(variant => {
          const root = document.querySelector(".pmv2-content"), selection = window.getSelection(), range = selection.getRangeAt(0);
          const target = new StaticRange({ startContainer: range.startContainer, startOffset: range.startOffset,
            endContainer: range.endContainer, endOffset: range.endOffset });
          const changed = new StaticRange({ startContainer: range.startContainer,
            startOffset: variant === "nonmatching" ? range.startOffset - 1 : range.startOffset,
            endContainer: range.endContainer, endOffset: variant === "noncollapsed" ? range.endOffset + 1 : variant === "nonmatching" ? range.endOffset - 1 : range.endOffset });
          const event = new InputEvent("beforeinput", { bubbles: true, cancelable: variant !== "noncancelable",
            inputType: variant === "replacement" ? "insertReplacementText" : "insertText", data: "x", isComposing: variant === "composing" });
          Object.defineProperty(event, "getTargetRanges", { value: () => variant === "missing" ? [] : [variant === "nonmatching" || variant === "noncollapsed" ? changed : target] });
          const before = window.pmV2Demo.source, caret = window.pmV2Demo.editor.getSourceSelection().head;
          root.dispatchEvent(event);
          return { prevented: event.defaultPrevented, before, after: window.pmV2Demo.source, caret,
            afterCaret: window.pmV2Demo.editor.getSourceSelection().head };
        }, variant);
        assert.equal(result.prevented, false, `${format}: ${variant} passes through`);
        assert.equal(result.after, result.before, `${format}: ${variant} does not commit`);
        assert.equal(result.afterCaret, result.caret, `${format}: ${variant} keeps caret`);
        await sourceIs("Before after.");
      }
      await mount(format);
      for (const text of ["か", "かん", "漢"]) {
        await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await sourceIs(`Before ${text}after.`);
        assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, 7 + text.length, `${format}: interim composition caret`);
      }
      await cdp.send("Input.insertText", { text: "漢字" });
      await sourceIs("Before 漢字after.");
      assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, 9, `${format}: composition caret`);
      await page.keyboard.type("x");
      await sourceIs("Before 漢字xafter.");
      const events = await page.evaluate(() => window.v2ImeEvents);
      assert.equal(events.some(event => event.type === "compositionstart"), true);
      assert.equal(events.some(event => event.type === "compositionupdate" && event.data === "漢"), true);
      assert.equal(events.some(event => event.type === "compositionend"), true);
      await mount(format);
      await cdp.send("Input.imeSetComposition", { text: "かん", selectionStart: 2, selectionEnd: 2 });
      await sourceIs("Before かんafter.");
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      await sourceIs("Before after.");
      await page.keyboard.type("x");
      await sourceIs("Before xafter.");
    }
  } finally { await cdp.detach(); }
}
