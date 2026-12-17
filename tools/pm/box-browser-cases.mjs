import assert from "node:assert/strict";

const tcolorbox = `\\documentclass{article}
\\usepackage{tcolorbox}
\\begin{document}

\\begin{tcolorbox}[title={Key result}, colback=blue!5, colframe=blue!50!black]
  The estimated effect is positive in all three waves, with a standard error of 0.02.
\\end{tcolorbox}

\\end{document}
`;

const markdownDiv = `<div class="box" markdown="1">

Markdown inside a *raw* wrapper.

</div>
`;

export async function checkBoxEditing(page) {
  await page.evaluate(source => window.mountCustomPaper("latex", source), tcolorbox);
  const box = page.locator('.ProseMirror .pm-container[data-env="tcolorbox"]');
  await box.waitFor({ state: "visible" });
  const header = box.locator(":scope > .pm-env-heading");
  await header.waitFor({ state: "visible" });
  const title = box.locator(":scope > .pm-env-heading > span");
  assert.equal(await title.textContent(), "Key result", "tcolorbox title is present in its visible header");
  const body = box.locator(":scope > .pm-container-body p");
  await body.waitFor({ state: "visible" });
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const editedBox = tcolorbox.replace("0.02.", "0.02. Updated.");
  assert.equal(await page.evaluate(() => window.currentText()), editedBox, "typing edits tcolorbox body prose and preserves its options");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), tcolorbox, "undo restores exact tcolorbox source");

  await page.evaluate(source => window.mountCustomPaper("markdown", source), markdownDiv);
  const div = page.locator(".ProseMirror .pm-container").filter({ has: page.locator("p", { hasText: "Markdown inside a raw wrapper." }) }).first();
  await div.waitFor({ state: "visible" });
  assert(await div.locator(":scope > .pm-env-heading").isHidden(), "no synthetic div heading");
  const divBody = div.locator(":scope > .pm-container-body p");
  await divBody.waitFor({ state: "visible" });
  assert.equal(await divBody.innerText(), "Markdown inside a raw wrapper.", "native div exposes its Markdown body as prose");
  await divBody.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const editedDiv = markdownDiv.replace("wrapper.", "wrapper. Updated.");
  assert.equal(await page.evaluate(() => window.currentText()), editedDiv, "typing edits native div body while retaining its wrapper syntax");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), markdownDiv, "undo restores exact native div source");
}
