import assert from "node:assert/strict";

const sourceFor = format => {
  if (format === "markdown" || format === "quarto") return "Alpha<!-- secret -->Beta\n";
  if (format === "typst") return "Alpha/* secret */Beta\n";
  if (format === "latex") return "\\documentclass{article}\n\\begin{document}\nAlpha% secret\nBeta\n\\end{document}\n";
  throw new Error(`Unsupported format: ${format}`);
};

export async function checkReaderComments(page, deployment, format) {
  const source = sourceFor(format);
  const response = await deployment.publish({ title: `Hidden comment conflict ${format}`, source_format: format, source });
  await page.goto(new URL(`/docs/${response.slug}`, deployment.browserBase).href);
  const editor = page.locator(".pm-paper .pmv2-content");
  await editor.waitFor({ state: "visible", timeout: 60000 });
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  assert.equal(await visual.getAttribute("aria-pressed"), "true", `${format}: starts in Visual mode`);
  const paragraph = editor.locator("p").filter({ hasText: "Alpha" }).first();
  await paragraph.waitFor({ state: "visible" });
  await paragraph.click();
  await paragraph.selectText();
  await page.keyboard.press("ArrowLeft");
  for (let index = 0; index < (format === "latex" ? 10 : 9); index++) await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await page.evaluate(() => getSelection().toString().replace(/\s/g, "")), "AlphaBeta", `${format}: V2 selection crosses the hidden comment`);
  await page.waitForFunction(() => Boolean(document.getSelection()?.toString().trim()));
  await page.keyboard.type("X");

  const dialog = page.locator(".pm-app-recovery");
  await dialog.waitFor({ state: "visible" });
  await dialog.getByText(/hidden comment|comment syntax/i).waitFor({ state: "visible" });
  const draft = dialog.locator("textarea");
  await draft.waitFor({ state: "visible" });
  assert.equal((await draft.inputValue()).trim(), "X",
    `${format}: rejected proposal is readable`);
  const editSource = dialog.getByRole("button", { name: /Edit in Source/i });
  await editSource.click();
  await page.locator(".cm-content").waitFor({ state: "visible" });
  const native = await page.locator(".cm-content").evaluate(node => node.cmTile.root.view.state.doc.toString());
  assert.equal(native, source, `${format}: source mode retains original native bytes`);
  const comment = format === "markdown" || format === "quarto" ? "<!-- secret -->" : format === "typst" ? "/* secret */" : "% secret";
  assert.equal((await page.evaluate(() => getSelection().toString())).trim(), comment, `${format}: source selection points at the hidden comment`);
  if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
  await editor.waitFor({ state: "visible" });
}
