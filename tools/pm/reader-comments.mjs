import assert from "node:assert/strict";

const sourceFor = format => {
  if (format === "markdown" || format === "quarto") return "Alpha<!-- secret -->Beta\n";
  if (format === "typst") return "Alpha/* secret */Beta\n";
  if (format === "latex") return "\\documentclass{article}\n\\begin{document}\nAlpha% secret\nBeta\n\\end{document}\n";
  throw new Error(`Unsupported format: ${format}`);
};

export async function checkReaderComments(page, deployment, format, v2Review = false, reviewUrl = value => value) {
  const source = sourceFor(format);
  const response = await deployment.publish({ title: `Hidden comment conflict ${format}`, source_format: format, source });
  await page.goto(reviewUrl(new URL(`/docs/${response.slug}`, deployment.browserBase).href));
  const editor = page.locator(v2Review ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible", timeout: 60000 });
  const visual = page.getByRole("switch", { name: "Visual mode" });
  assert.equal(await visual.getAttribute("aria-checked"), "true", `${format}: starts in Visual mode`);
  const paragraph = editor.locator("p").filter({ hasText: "Alpha" }).first();
  await paragraph.waitFor({ state: "visible" });
  if (v2Review) await paragraph.click();
  await paragraph.selectText();
  if (v2Review) {
    await page.keyboard.press("ArrowLeft");
    for (let index = 0; index < (format === "latex" ? 10 : 9); index++) await page.keyboard.press("Shift+ArrowRight");
    assert.equal(await page.evaluate(() => getSelection().toString().replace(/\s/g, "")), "AlphaBeta", `${format}: V2 selection crosses the hidden comment`);
  }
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
  const native = v2Review ? await page.locator(".cm-content").evaluate(node => node.cmTile.root.view.state.doc.toString())
    : await page.locator(".cm-content .cm-line").allTextContents().then(lines => lines.join("\n"));
  assert.equal(native, source, `${format}: source mode retains original native bytes`);
  const comment = format === "markdown" || format === "quarto" ? "<!-- secret -->" : format === "typst" ? "/* secret */" : "% secret";
  assert.equal((await page.evaluate(() => getSelection().toString())).trim(), comment, `${format}: source selection points at the hidden comment`);
  if (await visual.getAttribute("aria-checked") !== "true") await visual.click();
  await editor.waitFor({ state: "visible" });
}
