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
