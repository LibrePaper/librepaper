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
    const headingMenu = page.locator(".pm-heading-control select");
    assert.equal(await headingMenu.isDisabled(), false);
    assert.equal(await headingMenu.locator('option[value="h4"]').count(), format === "latex" ? 0 : 1);
    await headingMenu.selectOption("h2");
    const line = remote.split("\n")[0];
    const titled = format === "latex" ? remote.replace(line, `\\subsection{${line}}`)
      : remote.replace(line, `${format === "typst" ? "==" : "##"} ${line}`);
    await sourceIs(titled);
    await page.keyboard.type("K");
    await sourceIs(titled.replace("AlphaX", "AlphaXK"));
    await page.keyboard.press("Control+z");
    await sourceIs(titled);
    await headingMenu.selectOption("paragraph");
    await sourceIs(remote);
    await page.keyboard.press("Control+z");
    await sourceIs(titled);
    await page.keyboard.press("Control+z");
    await sourceIs(remote);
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

    const repeatedObjects = `Before ${opaque} and ${opaque} after.\n\nFollowing.`;
    await mount(format, repeatedObjects);
    const object = () => page.locator(".pmv2-opaque").filter({ hasText: "kept" }).nth(1);
    const dialog = page.locator(".pmv2-source-overlay");
    const input = dialog.locator("textarea");
    const action = name => dialog.locator(`[data-pmv2-object="${name}"]`);
    await object().click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), opaque);
    await input.fill("Long native source ".repeat(80));
    assert.equal(await input.evaluate(element => element.wrap), "soft");
    assert.equal(await input.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true,
      "native source wraps within the overlay");
    await action("cancel").click();
    await sourceIs(repeatedObjects);
    await object().click();
    const revisedObject = opaque.replace("kept", "revised");
    await input.fill(revisedObject);
    await action("apply").click();
    const secondObject = repeatedObjects.lastIndexOf(opaque);
    const revisedObjects = repeatedObjects.slice(0, secondObject) + revisedObject + repeatedObjects.slice(secondObject + opaque.length);
    await sourceIs(revisedObjects);
    await page.locator(".pmv2-opaque").filter({ hasText: "revised" }).click();
    await action("delete").click();
    await sourceIs(repeatedObjects.slice(0, secondObject) + repeatedObjects.slice(secondObject + opaque.length));
    await page.keyboard.press("Control+z");
    await sourceIs(revisedObjects);

    // A remote update keeps the draft readable but invalidates its exact base.
    await page.locator(".pmv2-opaque").filter({ hasText: "revised" }).click();
    await input.fill(revisedObject.replace("revised", "saved draft"));
    await page.evaluate(() => window.remoteInsert("Remote ", 0));
    await sourceIs("Remote " + revisedObjects);
    assert.equal(await action("apply").isDisabled(), true);
    assert.equal(await action("delete").isDisabled(), true);
    assert.equal(await input.inputValue(), revisedObject.replace("revised", "saved draft"));
    await action("cancel").click();
    await caret("Following", 9);
    await page.keyboard.type("X");
    await sourceIs(("Remote " + revisedObjects).replace("Following", "FollowingX"));

    const block = format === "latex" ? "\\begin{verbatim}\nkept\n\\end{verbatim}"
      : "```text\nkept\n```";
    const blockSource = `Before.\n\n${block}\n\nAfter.`;
    await mount(format, blockSource);
    await page.locator(".pmv2-opaque").filter({ hasText: "kept" }).click();
    await action("apply").click();
    await sourceIs(blockSource);
    await page.locator(".pmv2-opaque").filter({ hasText: "kept" }).click();
    await input.fill(block.replace("kept", "revised"));
    await action("apply").click();
    await sourceIs(blockSource.replace("kept", "revised"));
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
