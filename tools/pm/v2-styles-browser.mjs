import assert from "node:assert/strict";

/** App toolbar and native source host, with real browser selections. */
export async function checkV2Styles(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    assert.equal(await page.locator(".pmv2-content").count(), 1, "the case remains in V2");
  };
  const caret = async (text, offset = 0) => {
    const point = await page.evaluate(({ text, offset }) => {
      const view = document.querySelector(".pm-paper")?.pmV2?.view;
      if (!view) return null;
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
  const selectWord = async word => {
    await caret(word);
    for (let index = 0; index < word.length; index++) await page.keyboard.press("Shift+ArrowRight");
    await page.waitForFunction(word => { const {doc,selection} = document.querySelector(".pm-paper").pmV2.view.state;return doc.textBetween(selection.from,selection.to) === word; },word,{timeout:2500});
    assert.equal(await page.evaluate(() => {
      const view = document.querySelector(".pm-paper").pmV2.view;
      return view.state.doc.textBetween(view.state.selection.from, view.state.selection.to);
    }), word);
  };
  const toolbar = page.locator(".pm-app-toolbar");
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    for (const [command, label, typst, latex, markdown, tag] of [
      ["superscript", "Superscript", "#super[", "\\textsuperscript{", "^", "sup"],
      ["subscript", "Subscript", "#sub[", "\\textsubscript{", "~", "sub"],
    ]) {
      const source = "Before Ion after.\n\nFollowing prose.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await sourceIs(source);
      const button = toolbar.getByRole("button", { name: label, exact: true });
      assert.equal(await button.isEnabled(), true, `${format}: ${command} is available`);
      await selectWord("Ion");
      await button.click();
      const open = format === "latex" ? latex : format === "typst" ? typst : markdown;
      const close = format === "latex" ? "}" : format === "typst" ? "]" : markdown;
      const styled = source.replace("Ion", `${open}Ion${close}`);
      await sourceIs(styled);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).textContent(), "Ion");
      await toolbar.getByRole("button", { name: "Undo", exact: true }).click();
      await sourceIs(source);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).count(), 0);
      await toolbar.getByRole("button", { name: "Redo", exact: true }).click();
      await sourceIs(styled);
      await caret("Ion", 1);
      await page.keyboard.type("Z");
      const continued = styled.replace("Ion", "IZon");
      await sourceIs(continued);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).textContent(), "IZon");
      await caret("Following", 9);
      await page.keyboard.type("Q");
      const following = continued.replace("Following", "FollowingQ");
      await sourceIs(following);
      await selectWord("IZon");
      await button.click();
      const unstyled = following.replace(`${open}IZon${close}`, "IZon");
      await sourceIs(unstyled);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).count(), 0);
      await toolbar.getByRole("button", { name: "Undo", exact: true }).click();
      await sourceIs(following);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).textContent(), "IZon");
    }
  }
}
