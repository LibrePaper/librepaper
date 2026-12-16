import assert from "node:assert/strict";

const latexFigure = String.raw`\documentclass{article}
\begin{document}
\begin{figure}[ht]
\includegraphics[width=.5\linewidth]{plot.pdf}
\caption{Original caption.}
\label{fig:stable}
\end{figure}
\end{document}`;

export async function checkFrameControls(page) {
  await page.evaluate(source => window.mountCustomPaper("latex", source), latexFigure);
  const action = page.locator(".pm-frame-action").first();
  await action.waitFor();
  assert.equal(await action.getAttribute("aria-label"), "Edit source");
  assert.equal(await page.locator(".pm-figure img").evaluate(el => el.style.width), "50%");
  const boxBefore = await page.locator(".pm-figure").boundingBox();
  await action.click();
  const dialog = page.locator(".pm-frame-source-editor[open]");
  const input = dialog.locator("textarea");
  await input.fill((await input.inputValue()).replace("width=.5", "width=.7"));
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(() => window.currentText().includes("width=.7\\linewidth"));
  const editedFigure = await page.evaluate(() => window.currentText());
  assert(editedFigure.includes(String.raw`\label{fig:stable}`));
  assert(editedFigure.includes(String.raw`\caption{Original caption.}`));
  assert.equal(await page.locator(".pm-figure img").evaluate(el => el.style.width), "70%");
  const boxAfter = await page.locator(".pm-figure").boundingBox();
  assert.equal(boxAfter.x, boxBefore.x);

  const theorem = String.raw`\documentclass{article}
\newtheorem{claim}{Claim}
\begin{document}
\begin{claim}[Stable title]
Original theorem text.
\label{claim:stable}
\end{claim}
\end{document}`;
  await page.evaluate(source => window.mountCustomPaper("latex", source), theorem);
  await page.locator(".pm-container .pm-frame-action").click();
  const frameDialog = page.locator(".pm-frame-source-editor[open]");
  await frameDialog.locator("textarea").fill((await frameDialog.locator("textarea").inputValue()).replace("Original theorem text.", "Revised theorem text."));
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(() => window.currentText().includes("Revised theorem text."));
  const editedTheorem = await page.evaluate(() => window.currentText());
  assert(editedTheorem.includes(String.raw`\label{claim:stable}`));
  assert(editedTheorem.includes("[Stable title]"));

  const typst = `#let assumption(title, body) = block[= Assumption: #title #body]\n\n#assumption[Stable title][\n  Original body.\n]\n\n#block[Untitled built-in block.]`;
  await page.evaluate(source => window.mountCustomPaper("typst", source), typst);
  const title = page.locator(".pm-container-title").first();
  await title.fill("Updated title");
  await page.waitForFunction(() => window.currentText().includes("#assumption[Updated title]"));
  assert.equal(await page.locator(".pm-container-title").nth(1).isHidden(), true);
  assert((await page.evaluate(() => window.currentText())).includes("Original body."));

  const quarto = `---\ntitle: Source actions\nformat: html\n---\n\nBefore the cell.\n\n\`\`\`{r}\nx <- 1\n\`\`\`\n\nAfter the cell.\n`;
  await page.evaluate(source => window.mountCustomPaper("quarto", source), quarto);
  const cellFrame = page.locator(".pm-quarto-cell-frame");
  const cellAction = cellFrame.locator(":scope > .pm-frame-action");
  await cellAction.waitFor();
  assert.equal(await cellAction.getAttribute("aria-label"), "Edit source");
  assert.equal(await page.locator(".pm-quarto-cell-source").count(), 0, "the cell action has no visible Edit code button");
  const cellGeometry = await page.evaluate(() => {
    const frame = document.querySelector(".pm-quarto-cell-frame");
    const action = frame.querySelector(":scope > .pm-frame-action").getBoundingClientRect();
    const cell = frame.querySelector(".pm-quarto-cell").getBoundingClientRect();
    const prose = frame.parentElement.querySelector("p").getBoundingClientRect();
    return { actionLeft: action.left, actionRight: action.right, cellLeft: cell.left, proseLeft: prose.left };
  });
  assert(Math.abs(cellGeometry.cellLeft - cellGeometry.proseLeft) < 1, "cell content aligns with surrounding prose");
  assert(cellGeometry.actionRight <= cellGeometry.cellLeft, "the pencil sits in the margin outside the clipped cell frame");
  await cellAction.click();
  const cellDialog = page.locator(".pm-object-editor[open]");
  await cellDialog.waitFor();
  assert((await cellDialog.locator("textarea").inputValue()).includes("x <- 1"));
  await cellDialog.getByRole("button", { name: "Cancel", exact: true }).click();

  const rawAndMath = "Before objects.\n\n$$\nx + y = z\n$$\n\n```{=html}\n<strong>opaque source</strong>\n```\n\nAfter objects.\n";
  await page.evaluate(source => window.mountCustomPaper("markdown", source), rawAndMath);
  const mathAction = page.locator(".pm-display-math-frame > .pm-frame-action");
  const rawAction = page.locator(".pm-raw-frame > .pm-frame-action");
  await mathAction.waitFor();
  await rawAction.waitFor();
  assert.equal(await mathAction.getAttribute("aria-label"), "Edit source");
  assert.equal(await rawAction.getAttribute("aria-label"), "Edit source");
  assert.equal(await page.locator(".pm-display-math-frame .pm-display-math").getAttribute("role"), "button");
  assert.equal(await page.locator(".pm-raw-frame .pm-raw-block").getAttribute("role"), "button");
  await rawAction.focus();
  await page.keyboard.press("Enter");
  const rawDialog = page.locator(".pm-object-editor[open]");
  await rawDialog.waitFor();
  assert((await rawDialog.locator("textarea").inputValue()).includes("opaque source"));
  await rawDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await mathAction.click();
  const mathDialog = page.locator(".pm-object-editor[open]");
  await mathDialog.waitFor();
  assert((await mathDialog.locator("textarea").inputValue()).includes("x + y = z"));
  await mathDialog.getByRole("button", { name: "Cancel", exact: true }).click();
}
