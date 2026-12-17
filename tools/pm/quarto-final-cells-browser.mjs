import assert from "node:assert/strict";

const cell = '```{r}\n#| label: tbl-pair\n#| tbl-cap: "Two tables."\n#| tbl-subcap:\n#|   - "Before"\n#|   - "After"\n#| layout-ncol: 2\n\nknitr::kable(a)\nknitr::kable(b)\n```';
const manuscript = block => `Before stays.\n\n${block}\n\nAfter stays.\n`;
const waitSource = (page, source) => page.waitForFunction(value => window.currentText() === value, source);

/** Literal table captions remain live prose through YAML escaping, dialogs and undo. */
export async function checkFinalCells(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const mount = async source => {
    await page.evaluate(source => window.mountCustomPaper("quarto", source), source);
    await editor.waitFor({ state: "visible" });
    await waitSource(page, source);
  };
  const sourceIs = async expected => {
    await waitSource(page, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  for (const callout of [false, true]) {
    const wrap = value => callout ? `::: {.callout-note}\n\n${value}\n\n:::` : value;
    for (const [caption, split] of [["Two tables.", 4], ["Before", 3], ["After", 2]]) {
      const source = manuscript(wrap(cell));
      await mount(source);
      const paragraph = page.locator(".pm-quarto-cell-caption p").filter({ hasText: new RegExp(`^${caption.replace(".", "\\.")}$`) });
      await paragraph.click();
      await page.keyboard.press("Home");
      for (let at = 0; at < split; at++) await page.keyboard.press("ArrowRight");
      await page.keyboard.type('"x"');
      const editedCaption = caption.slice(0, split) + '"x"' + caption.slice(split);
      const encoded = editedCaption.replaceAll('"', '\\"');
      const typed = source.replace(`"${caption}"`, `"${encoded}"`);
      await sourceIs(typed);
      assert.equal(await page.locator(".pm-quarto-cell-caption p").filter({ hasText: editedCaption }).innerText(), editedCaption);

      await page.locator(".pm-quarto-cell-frame > .pm-frame-action").click();
      const inspector = page.locator("dialog.pm-object-editor textarea");
      await inspector.waitFor();
      const opened = await inspector.inputValue();
      assert.equal(opened.includes(`"${encoded}"`), true, "inspector starts with the latest typed caption");
      await inspector.fill(opened.replace(`"${encoded}"`, '"Dialog caption"'));
      await inspector.press("Control+Enter");
      const replaced = typed.replace(`"${encoded}"`, '"Dialog caption"');
      await sourceIs(replaced);
      await editor.focus();
      await page.keyboard.press("Control+z");
      await sourceIs(typed);
      assert.equal(await page.locator(".pm-quarto-cell-caption p").filter({ hasText: editedCaption }).innerText(), editedCaption, "dialog undo preserves earlier typing instead of restoring the initial caption");

      await editor.locator("p").filter({ hasText: /^After stays\.$/ }).click();
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await sourceIs(typed.replace("After stays.", "After stays.!"));
    }
  }

  const metadata = '---\nproject:\n  type: manuscript\n\nmanuscript:\n  code-links:\n    - text: "Repository"\n      href: https://github.com/example/project\n      icon: github\n  meca-bundle: true\n---\n\nBody stays.\n';
  await mount(metadata);
  const start = await editor.locator(".pm-document-code-link").filter({ hasText: /^Repository$/ }).evaluate(node => {
    node.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getClientRects()[0];
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(start.x, start.y);
  for (let at = 0; at < 4; at++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type('"x"');
  const changed = metadata.replace('"Repository"', '"Repo\\"x\\"sitory"');
  await sourceIs(changed);
  await page.keyboard.press("Control+z");
  await sourceIs(metadata);
}
