import assert from "node:assert/strict";

const equationSource = String.raw`\documentclass{article}
\begin{document}
Before $x+1$ after.
\end{document}`;

const figureSource = String.raw`\documentclass{article}
\begin{document}
Before.

\begin{figure}
\centering
\includegraphics{figure.png}
\caption{Original caption}
\label{fig:original}
\end{figure}

After.
\end{document}`;

/** Browser coverage for dirty object and frame source dialogs. */
export async function checkDialogDraftRecovery(page) {
  await page.evaluate(source => window.mountCustomPaper("latex", source), equationSource);
  await page.locator(".pm-paper").waitFor();
  await page.locator(".pm-math").click();
  let dialog = page.locator("dialog.pm-object-editor");
  await dialog.waitFor();
  await dialog.locator("textarea").fill("x+2");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.getByRole("button", { name: "Discard draft" }).evaluate(el => el === document.activeElement), true, "dirty Escape focuses the explicit discard action");
  assert.equal(await page.locator(".pm-app-recovery").count(), 0, "ordinary Escape does not create an unfinished draft banner");
  assert.equal(await page.evaluate(() => window.currentText()), equationSource, "dismissal keeps the authoritative source unchanged");
  await dialog.getByRole("button", { name: "Discard draft" }).click();
  assert.equal(await page.locator(".pm-app-recovery").count(), 0, "explicit discard closes without recovery banner");

  await page.evaluate(source => window.mountCustomPaper("latex", source), figureSource);
  await page.locator(".pm-frame-action").click();
  let frame = page.locator("dialog.pm-frame-source-editor");
  await frame.waitFor();
  const original = await frame.locator("textarea").inputValue();
  await frame.locator("textarea").fill(original.replace("Original caption", "Updated caption"));
  await page.keyboard.press("Escape");
  assert.equal(await frame.getByRole("button", { name: "Discard draft" }).evaluate(el => el === document.activeElement), true, "dirty frame Escape focuses the explicit discard action");
  await page.evaluate(() => window.switchSource(false));
  await page.evaluate(() => window.switchSource(true));
  let recovery = page.locator(".pm-app-recovery");
  await recovery.waitFor();
  await recovery.getByRole("button", { name: "Resume edit" }).click();
  frame = page.locator("dialog.pm-frame-source-editor");
  await frame.waitFor();
  assert.match(await frame.locator("textarea").inputValue(), /Updated caption/);
  await frame.getByRole("button", { name: "Apply changes" }).click();
  assert.equal(await page.evaluate(() => window.currentText()), figureSource.replace("Original caption", "Updated caption"));

  await page.evaluate(source => window.mountCustomPaper("latex", source), equationSource);
  await page.locator(".pm-math").click();
  dialog = page.locator("dialog.pm-object-editor");
  await dialog.waitFor();
  await dialog.locator("textarea").fill("x+9");
  await page.evaluate(() => {
    const text = window.currentText();
    window.remoteInsert("Remote ", text.indexOf("Before"));
  });
  recovery = page.locator(".pm-app-recovery");
  await recovery.waitFor();
  assert.match(await recovery.locator(":scope > summary").innerText(), /source changed/i);
  assert.equal(await recovery.getByRole("button", { name: "Resume edit" }).count(), 0, "stale drafts cannot be applied to a new source revision");
  assert.equal(await recovery.locator("textarea").first().inputValue(), "x+9");
  assert.match(await page.evaluate(() => window.currentText()), /Remote Before/);
  await recovery.getByRole("button", { name: "Discard draft" }).click();
  assert.equal(await page.locator(".pm-app-recovery").count(), 0, "discard removes the retained copy");

  await page.evaluate(source => window.mountCustomPaper("latex", source), figureSource);
  await page.locator(".pm-frame-action").click();
  frame = page.locator("dialog.pm-frame-source-editor");
  await frame.waitFor();
  const frameDraft = (await frame.locator("textarea").inputValue()).replace("Original caption", "Remote conflict draft");
  await frame.locator("textarea").fill(frameDraft);
  await page.evaluate(() => {
    const text = window.currentText();
    window.remoteInsert("Remote ", text.indexOf("Before"));
  });
  recovery = page.locator(".pm-app-recovery");
  await recovery.waitFor();
  assert.match(await recovery.locator(":scope > summary").innerText(), /cannot be applied/i);
  assert.equal(await recovery.getByRole("button", { name: "Resume edit" }).count(), 0, "stale frame source is copy-only");
  assert.match(await recovery.locator("textarea").first().inputValue(), /Remote conflict draft/);
  const comparison = recovery.locator(".pm-draft-comparison");
  await comparison.locator("summary").click();
  assert.equal(await comparison.locator("textarea").nth(0).inputValue(), frameDraft.replace("Remote conflict draft", "Original caption"));
  assert.equal(await comparison.locator("textarea").nth(1).inputValue(), await page.evaluate(() => window.currentText()));
  assert.match(await page.evaluate(() => window.currentText()), /Remote Before/);
  await page.evaluate(() => window.switchSource(false));
  await page.locator(".cm-content").waitFor({state: "visible"});
  await page.evaluate(() => window.switchSource(true));
  await page.locator(".pm-paper .ProseMirror").waitFor();
  recovery = page.locator(".pm-app-recovery");
  await recovery.waitFor();
  assert.equal(await recovery.getByRole("button", {name: "Resume edit"}).count(), 0, "mode switching does not make stale source resumable");
  assert.match(await recovery.locator("textarea").first().inputValue(), /Remote conflict draft/, "mode switching retains the stale local copy");
}
