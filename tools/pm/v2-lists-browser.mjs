import assert from "node:assert/strict";

/** Existing signed-in app harness; real V2 toolbar clicks and host undo. */
export async function checkV2Lists(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    for (const ordered of [false, true]) {
      const style = format === "latex" ? "\\textbf{Bold}" : format === "typst" ? "#strong[Bold]" : "**Bold**";
      const source = `Before ${style} after.\n\nFollowing.`;
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const point = await page.evaluate(() => {
        const view = document.querySelector(".pm-paper").pmV2.view;
        const bounds = view.coordsAtPos(4);
        return { x: bounds.left, y: (bounds.top + bounds.bottom) / 2 };
      });
      await page.mouse.click(point.x, point.y);
      // Toolbar order is shared with the translated V1 command catalogue.
      const button = page.locator(".pm-app-toolbar button").filter({ hasText: ordered ? "1≡" : "•≡" });
      assert.equal(await button.isEnabled(), true);
      await button.click();
      const marker = format === "latex" ? "\\item " : ordered ? format === "typst" ? "+ " : "1. " : "- ";
      const environment = ordered ? "enumerate" : "itemize";
      const body = source.split("\n\n")[0];
      const expected = (format === "latex" ? `\\begin{${environment}}\n` : "") + marker + body +
        (format === "latex" ? `\n\\end{${environment}}` : "") + "\n\nFollowing.";
      await sourceIs(expected);
      await page.keyboard.type("X");
      await sourceIs(expected.replace("Before", "BefXore"));
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(expected);
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(source);
    }
  }
  const caretAt = async (text, offset) => {
    const point = await page.evaluate(({ text, offset }) => {
      const view = document.querySelector(".pm-paper").pmV2.view;
      let position = null;
      view.state.doc.descendants((node, at) => {
        if (position == null && node.isText && node.text.includes(text)) position = at + node.text.indexOf(text) + offset;
      });
      if (position == null) return null;
      const box = view.coordsAtPos(position);
      return { x: box.left, y: (box.top + box.bottom) / 2 };
    }, { text, offset });
    assert.ok(point);
    await page.mouse.click(point.x, point.y);
  };
  const markerIs = async (text, expected) => {
    const displayed = await page.locator('.pmv2-content [data-kind="item"]').filter({ hasText: text }).evaluate(element => {
      const content = getComputedStyle(element, "::before").content;
      return content && content !== "none" && content !== "normal"
        ? content.replace(/^["']|["']$/g, "").trim() : null;
    });
    assert.equal(displayed, expected, `numbered ${text} has its real visible marker`);
  };
  for (const format of ["markdown", "quarto", "typst"]) {
    const source = "- Outer\n  1. One\n  2. Two\n\nFollowing.";
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await markerIs("One", "1.");
    await markerIs("Two", "2.");
    const positions = await page.evaluate(() => {
      const root = document.querySelector(".pmv2-content");
      const x = text => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
          const start = node.textContent.indexOf(text);
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start); range.setEnd(node, start + text.length);
          return range.getBoundingClientRect().left;
        }
        return null;
      };
      return { outer: x("Outer"), one: x("One"), two: x("Two") };
    });
    assert.equal(Object.values(positions).every(Number.isFinite), true, "real text ranges exist for all list items");
    assert.ok(Math.abs(positions.one - positions.two) <= 1, "nested item text starts align within one CSS pixel");
    assert.ok(positions.one > positions.outer + 1 && positions.two > positions.outer + 1, "both nested item texts sit right of Outer");
    await caretAt("Two", 3);
    await page.keyboard.press("Enter");
    const split = source.replace("  2. Two", "  2. Two\n  3. ");
    await sourceIs(split);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
    await page.keyboard.type("Three");
    const typed = split.replace("  3. ", "  3. Three");
    await sourceIs(typed);
    await markerIs("Three", "3.");
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(split);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(typed);
    await markerIs("Three", "3.");
    await caretAt("Following", 9);
    await page.keyboard.type("X");
    await sourceIs(typed.replace("Following", "FollowingX"));
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  }

}
