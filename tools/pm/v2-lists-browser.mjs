import assert from "node:assert/strict";

/** Existing signed-in app harness; real V2 toolbar clicks and host undo. */
export async function checkV2Lists(page) {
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
      const button = page.locator(".pm-app-toolbar").getByRole("button", { name: ordered ? "Numbered list" : "Bulleted list", exact: true });
      assert.equal(await button.isEnabled(), true);
      await button.click();
      const marker = format === "latex" ? "\\item " : ordered ? format === "typst" ? "+ " : "1. " : "- ";
      const environment = ordered ? "enumerate" : "itemize";
      const body = source.split("\n\n")[0];
      const expected = (format === "latex" ? `\\begin{${environment}}\n` : "") + marker + body +
        (format === "latex" ? `\n\\end{${environment}}` : "") + "\n\nFollowing.";
      await sourceIs(expected);
      await button.click();
      await sourceIs(source);
      assert.deepEqual(await page.evaluate(() => {
        const { view } = document.querySelector(".pm-paper").pmV2;
        return { focused: view.hasFocus(), offset: view.state.selection.$head.parentOffset, empty: view.state.selection.empty };
      }), { focused: true, offset: 3, empty: true }, `${format}: unwrap preserves visible caret and focus`);
      await page.keyboard.type("Y");
      await sourceIs(source.replace("Before", "BefYore"));
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(source);
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(expected);
      await page.keyboard.press(`${modifier}+Shift+z`);
      await sourceIs(source);
      // Restore the independently known prose caret before reapplying the list.
      await page.mouse.click(point.x, point.y);
      await button.click();
      await sourceIs(expected);
      assert.deepEqual(await page.evaluate(() => {
        const pane = document.querySelector(".pm-paper"), { view } = pane.pmV2;
        return { focused: view.hasFocus(), offset: view.state.selection.$head.parentOffset,
          native: pane.pmV2.getSnapshot().fields.find(field => field.text.startsWith("Before")).from + view.state.selection.$head.parentOffset };
      }), { focused: true, offset: 3, native: expected.indexOf("Before") + 3 }, `${format}: reapply preserves the prose insertion point`);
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

  const caretIs = async (native, kind, text, offset) => {
    const actual = await page.evaluate(({ native, kind, text, offset }) => {
      const pane = document.querySelector(".pm-paper"), selection = pane.pmV2.view.state.selection;
      return { empty: selection.empty, kind: selection.$from.parent.attrs.kind,
        text: selection.$from.parent.textContent, offset: selection.$from.parentOffset,
        nativeOwner: pane.pmV2.getSnapshot().fields.some(field => field.kind === kind && field.text === text && field.from + offset === native) };
    }, { native, kind, text, offset });
    assert.deepEqual(actual, { empty: true, kind, text, offset, nativeOwner: true });
  };
  const items = page.locator('.pmv2-content [data-kind="item"]');
  const emptySelectionKindIs = async (kind, label) => {
    const actual = await page.evaluate(() => {
      const selection = document.querySelector(".pm-paper").pmV2.view.state.selection;
      return { empty: selection.empty, kind: selection.$from.parent.attrs.kind, text: selection.$from.parent.textContent };
    });
    assert.deepEqual(actual, { empty: true, kind, text: "" }, label);
  };
  const splitCases = [
    { format: "markdown", list: "- One\n- Two" },
    { format: "markdown", list: "1. One\n2. Two" },
    { format: "markdown", list: "- [x] One\n- [ ] Two" },
    { format: "markdown", list: "- [ ] One\n- [x] Two" },
    { format: "typst", list: "- One\n- Two" },
    { format: "typst", list: "- [x] One\n- [ ] Two" },
    { format: "quarto", list: "- One\n- Two" },
    { format: "org", list: "- One\n- Two" },
    { format: "latex", list: "\\begin{itemize}\n\\item One\n\\item Two\n\\end{itemize}" },
  ];
  for (const { format, list } of splitCases) {
    const source = `${list}\n\nFollowing.`;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caretAt("One", 3);
    await page.keyboard.press("Enter");
    assert.equal(await items.count(), 3, `${format}: Enter inserts an item between the original items`);
    await emptySelectionKindIs("item", `${format}: Enter leaves the caret in an empty item`);
    await page.keyboard.press("Backspace");
    assert.equal(await items.count(), 2, `${format}: first Backspace turns the inserted item into an empty paragraph`);
    await emptySelectionKindIs("prose", `${format}: first Backspace leaves an empty paragraph`);
    await page.keyboard.press("Backspace");
    await sourceIs(source);
    assert.equal(await items.count(), 2, `${format}: second Backspace restores both list items`);
    await caretIs(list.indexOf("One") + 3, "item", "One", 3);
  }
  for (const format of ["latex", "markdown", "quarto", "typst"]) {
    const list = format === "latex" ? "\\begin{itemize}\n\\item One\n\\end{itemize}" : "- One";
    const source = `${list}\n\nFollowing.`;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caretAt("One", 3);
    await page.keyboard.press("Enter");
    const entered = source.replace(format === "latex" ? "\\item One" : "- One", format === "latex" ? "\\item One\n\\item " : "- One\n- ");
    const emptyItemAt = format === "latex" ? entered.lastIndexOf("\\item ") + 6 : entered.indexOf("\n- ") + 3;
    await sourceIs(entered);
    assert.equal(await items.count(), 2);
    assert.equal(await items.last().textContent(), "");
    await caretIs(emptyItemAt, "item", "", 0);
    await page.keyboard.press("Enter");
    const exited = `${list}\n\n\n\nFollowing.`, emptyProseAt = list.length + 2;
    await sourceIs(exited);
    assert.equal(await items.count(), 1);
    assert.equal(await items.first().textContent(), "One");
    await caretIs(emptyProseAt, "prose", "", 0);
    await page.keyboard.type("New");
    const typed = `${list}\n\nNew\n\nFollowing.`;
    await sourceIs(typed);
    await caretIs(emptyProseAt + 3, "prose", "New", 3);
    assert.equal(await items.count(), 1, "New is a normal paragraph after the surviving item");
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(exited);
    await caretIs(emptyProseAt, "prose", "", 0);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(entered);
    assert.equal(await items.count(), 2);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(exited);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(typed);
    await caretAt("Following", 9);
    await page.keyboard.type("X");
    const continued = typed.replace("Following", "FollowingX");
    await sourceIs(continued);
    await caretIs(continued.indexOf("FollowingX") + 10, "prose", "FollowingX.", 10);
    assert.equal(await items.count(), 1);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  }

  for (const format of ["latex", "markdown", "quarto", "typst", "org"]) {
    const latex = format === "latex";
    const marker = latex ? "\\item " : "- ";
    const list = latex ? "\\begin{itemize}\n\\item One\n\\end{itemize}" : "- One";
    const source = `${list}\n\nFollowing.`;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });

    await caretAt("One", 0);
    await page.keyboard.press("Backspace");
    const prose = "One\n\nFollowing.";
    await sourceIs(prose);
    assert.equal(await items.count(), 0);
    await caretIs(0, "prose", "One", 0);
    await page.keyboard.type("X");
    await sourceIs("X" + prose);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(prose);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);
    assert.equal(await items.count(), 1);

    await caretAt("One", 3);
    await page.keyboard.press("Enter");
    const entered = source.replace(marker + "One", marker + "One\n" + marker);
    await sourceIs(entered);
    assert.equal(await items.count(), 2);
    await caretIs(entered.lastIndexOf(marker) + marker.length, "item", "", 0);
    await page.keyboard.press("Backspace");
    await sourceIs(`${list}\n\n\n\nFollowing.`);
    assert.equal(await items.count(), 1);
    await caretIs(list.length + 2, "prose", "", 0);
    await page.keyboard.type("New");
    await sourceIs(`${list}\n\nNew\n\nFollowing.`);
    await caretIs(list.length + 5, "prose", "New", 3);
    assert.equal(await items.count(), 1);
  }

}
