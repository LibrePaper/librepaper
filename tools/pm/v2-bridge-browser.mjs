import assert from "node:assert/strict";

/** Real app pane, CodeMirror source host, Loro undo and peer updates. */
export async function checkV2Bridge(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const mount = async (format, source, props = {}) => {
    await page.evaluate(({ format, source, props }) => window.mountCustomPaper(format, source, "default", props), { format, source, props });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await sourceIs(source);
  };
  const caret = async (text, offset) => {
    const point = await page.evaluate(({ text, offset }) => {
      const view = document.querySelector(".pm-paper")?.pmV2?.view;
      if (!view) return null;
      let position = null;
      view.state.doc.descendants((node, at) => {
        if (position == null && node.isText && node.text.includes(text)) position = at + node.text.indexOf(text) + offset;
      });
      if (position == null) return null;
      const bounds = view.coordsAtPos(position);
      return { x: bounds.left, y: (bounds.top + bounds.bottom) / 2 };
    }, { text, offset });
    assert.equal(Boolean(point), true);
    await page.mouse.click(point.x, point.y);
  };
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const source = "Alpha beta.\n\nFollowing paragraph.";
    await mount(format, source);
    await caret("Alpha", 5);
    await page.keyboard.type("X");
    const local = source.replace("Alpha", "AlphaX");
    await sourceIs(local);
    await page.keyboard.press("Control+z");
    await sourceIs(source);
    await page.keyboard.press("Control+Shift+z");
    await sourceIs(local);
    await page.evaluate(() => window.remoteInsert("Remote ", 0));
    const remote = "Remote " + local;
    await sourceIs(remote);
    await page.keyboard.type("Y");
    const continued = remote.replace("AlphaX", "AlphaXY");
    await sourceIs(continued);
    await page.keyboard.press("Control+z");
    await sourceIs(remote);
    // Unsupported toolbar commands are visibly disabled, rather than applied
    // through an unimplemented V2 compatibility method.
    assert.equal(await page.locator("[data-pm-insert-citation]").isDisabled(), true);
    assert.equal(await page.locator(".pm-heading-control select").isDisabled(), true);
    await page.evaluate(() => window.editorComponent().$set({ editable: false }));
    await page.locator(".pmv2-content").waitFor({ state: "detached" });
    assert.equal(await page.locator(".pm-paper").count(), 0, "read-only mode removes the editable pane");
    await sourceIs(remote);
    await page.evaluate(() => window.editorComponent().$set({ editable: true }));
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await sourceIs(remote);
    const opaque = format === "latex" ? String.raw`\unknown{kept}` : format === "typst" ? "#unknown(kept)" : "`kept`";
    await mount(format, `Before.\n\n${opaque}\n\nAfter.`);
    await caret("After", 5);
    await page.keyboard.type("Z");
    await sourceIs(`Before.\n\n${opaque}\n\nAfterZ.`);
  }
  // Review can turn on and off on the same mounted Editor. V2 must yield to
  // V1 while tracked review is enabled and return only after it is disabled.
  await mount("markdown", "Alpha beta.\n\nFollowing.");
  await page.evaluate(() => window.editorComponent().startTracking());
  await page.waitForFunction(() => !document.querySelector(".pmv2-content") && Boolean(document.querySelector(".pm-paper")?.pmEditor));
  await sourceIs("Alpha beta.\n\nFollowing.");
  await page.evaluate(() => window.editorComponent().stopTracking());
  await page.locator(".pmv2-content").waitFor({ state: "visible" });
  await sourceIs("Alpha beta.\n\nFollowing.");
}
