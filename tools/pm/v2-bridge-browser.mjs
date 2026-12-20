import assert from "node:assert/strict";
import { checkPlainMove } from "./v2-clipboard-browser.mjs";
import { checkProofing } from "./proofing-browser.mjs";
import { chooseBlockStyle, headingControl } from "./heading-control-browser.mjs";

/** Real app pane, CodeMirror source host, Loro undo and peer updates. */
export async function checkV2Bridge(page) {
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
    if (page.context().browser()?.browserType().name() === "chromium") await checkPlainMove(page, format, mount, sourceIs);
    const source = "Alpha beta.\n\nFollowing paragraph.";
    await mount(format, source);
    await caret("Alpha", 0);
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Backspace");
    await sourceIs("\n\nFollowing paragraph.");
    await caret("Following paragraph", "Following paragraph.".length);
    await page.keyboard.type("X");
    await sourceIs("\n\nFollowing paragraph.X");
    await page.keyboard.press("Control+z");
    await sourceIs("\n\nFollowing paragraph.");
    await page.keyboard.press("Control+z");
    await sourceIs(source);

    await caret("Alpha", 5);
    await page.keyboard.type("X");
    const local = source.replace("Alpha", "AlphaX");
    await sourceIs(local);
    await page.keyboard.press("Control+z");
    await sourceIs(source);
    await page.keyboard.press("Control+Shift+z");
    await sourceIs(local);
    await page.keyboard.type("Y");
    await sourceIs(source.replace("Alpha", "AlphaXY"));
    await page.keyboard.press("Control+z");
    await sourceIs(local);
    await page.evaluate(() => window.remoteInsert("Remote ", 0));
    const remote = "Remote " + local;
    await sourceIs(remote);
    await page.keyboard.type("Y");
    const continued = remote.replace("AlphaX", "AlphaXY");
    await sourceIs(continued);
    await page.keyboard.press("Control+z");
    await sourceIs(remote);
    const citationButton = page.locator(".pm-app-toolbar").getByRole("button", { name: "Insert citation", exact: true });
    assert.equal(await citationButton.isEnabled(), true);
    const headingMenu = headingControl(page);
    assert.equal(await headingMenu.getAttribute("data-block-style"), "paragraph");
    assert.equal(await headingMenu.isEnabled(), true);
    await headingMenu.click();
    const openHeadingMenu = page.locator(".explorer-menu:visible");
    await openHeadingMenu.waitFor({ state: "visible" });
    assert.equal(await openHeadingMenu.locator('[role="menuitem"][data-block-style="h4"]:visible').count(), format === "latex" ? 0 : 1);
    await openHeadingMenu.locator('[role="menuitem"][data-block-style="h2"]:visible').click();
    const line = remote.split("\n")[0];
    const titled = format === "latex" ? remote.replace(line, `\\subsection{${line}}`)
      : remote.replace(line, `${format === "typst" ? "==" : "##"} ${line}`);
    await sourceIs(titled);
    await page.keyboard.type("K");
    await sourceIs(titled.replace("AlphaX", "AlphaXK"));
    await page.keyboard.press("Control+z");
    await sourceIs(titled);
    assert.equal(await headingMenu.getAttribute("data-block-style"), "h2");
    await chooseBlockStyle(page, "paragraph");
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
    const opaque = format === "latex" ? String.raw`\unknown{kept}` : format === "typst" ? "#unknown(kept)" : "``kept``";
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
  // Switch between two native formats in the same mounted Editor.
  const markdownSource = "Markdown paragraph.\n\nFollowing Markdown.";
  const orgSource = "Org paragraph.\n\nFollowing Org.";
  await mount("markdown", markdownSource);
  const markdownFile = await page.evaluate(() => window.activeFile());
  const orgFile = await page.evaluate(source => window.addTestFile("notes.org", source), orgSource);
  await page.evaluate(file => window.showTestFile(file, "org"), orgFile);
  const visual = page.locator(".pmv2-content");
  await visual.getByText("Org paragraph.", { exact: true }).waitFor({ state: "visible" });
  await sourceIs(orgSource);
  await caret("Org paragraph.", "Org paragraph.".length);
  await page.keyboard.type("X");
  await sourceIs(orgSource.replace("Org paragraph.", "Org paragraph.X"));
  await page.keyboard.press("Control+z");
  await sourceIs(orgSource);
  await page.evaluate(file => window.showTestFile(file, "markdown"), markdownFile);
  await visual.getByText("Markdown paragraph.", { exact: true }).waitFor({ state: "visible" });
  await sourceIs(markdownSource);
  await caret("Markdown", 8);
  await page.keyboard.type("X");
  await sourceIs(markdownSource.replace("Markdown paragraph.", "MarkdownX paragraph."));
  await page.keyboard.press("Control+z");
  await sourceIs(markdownSource);

  {
    const source = [
      "### Where rendering happens", "",
      "| Client or service | Role | Trade-off |",
      "| --- | --- | --- |",
      "| Browser client | Edit, preview | Local work |",
      "",
    ].join("\n");
    await mount("quarto", source);
    const header = visual.getByRole("columnheader", { name: "Role", exact: true });
    await header.waitFor({ state: "visible" });
    await caret("Role", "Role".length);
    await page.keyboard.type(" of client");
    await sourceIs(source.replace("| Role |", "| Role of client |"));
    await visual.getByRole("columnheader", { name: "Role of client", exact: true }).waitFor({ state: "visible" });
    await page.keyboard.press("Control+z");
    await sourceIs(source);
    await header.waitFor({ state: "visible" });
  }

  // Tracking toggles on the same mounted Editor retain the V2 implementation.
  await mount("markdown", "Alpha beta.\n\nFollowing.");
  await page.evaluate(() => window.editorComponent().startTracking());
  await page.locator(".pmv2-content").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => Boolean(document.querySelector(".pm-paper")?.pmV2)), true);
  await sourceIs("Alpha beta.\n\nFollowing.");
  await page.evaluate(() => window.editorComponent().stopTracking());
  await page.locator(".pmv2-content").waitFor({ state: "visible" });
  await sourceIs("Alpha beta.\n\nFollowing.");
  const viewport = page.viewportSize();
  try {
    await page.setViewportSize({ width: 320, height: 400 });
    const headers = Array.from({ length: 10 }, (_, index) => `LongColumn${index}Heading`);
    const source = `| ${headers.join(" | ")} |\n| ${headers.map(() => "---").join(" | ")} |\n| ${headers.map((_, index) => index === 9 ? "Last" : `Cell${index}`).join(" | ")} |`;
    await mount("markdown", source);
    const table = page.locator(".pmv2-content table"), pencil = page.locator(".pmv2-sourced > .pmv2-figure-source");
    assert.equal(await table.evaluate(node => node.scrollWidth > node.clientWidth + 1), true, "wide table scrolls locally");
    const withinScreen = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    assert.equal(await withinScreen(), true, "wide table does not widen the page");
    await pencil.focus();
    await page.keyboard.press("Enter");
    const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), source);
    assert.equal(await dialog.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
        Math.abs((rect.left + rect.right) / 2 - innerWidth / 2) <= 2 && Math.abs((rect.top + rect.bottom) / 2 - innerHeight / 2) <= 2;
    }), true, "keyboard-opened dialog is centered within the compact viewport");
    assert.equal(await input.evaluate(node => { const rect = node.getBoundingClientRect(); return document.activeElement === node && node.matches(":focus-visible") && getComputedStyle(node).outlineStyle !== "none" && rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight; }), true, "source textarea has visible keyboard focus");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await sourceIs(source);
    await table.locator("td").filter({ hasText: /^Last$/ }).scrollIntoViewIfNeeded();
    await caret("Last", 4);
    await page.keyboard.type("X");
    await sourceIs(source.replace("Last", "LastX"));
    assert.equal(await withinScreen(), true, "last-cell editing keeps overflow local");
    await page.keyboard.press("Control+z");
    await sourceIs(source);
  } finally { await page.setViewportSize(viewport); }
  await checkProofing(page);
  assert.equal(await page.locator(".pmv2-content").count(), 1, "proofing interactions retain V2");

}
