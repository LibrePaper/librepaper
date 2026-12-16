import assert from "node:assert/strict";

const cases = [
  { format: "latex", selector: ".pm-frame-source-editor", source: String.raw`\documentclass{article}
\begin{document}
Anchor prose.
\begin{figure}
\includegraphics[width=.5\linewidth]{plot.pdf}
\caption{Original words.}
\label{fig:a}
\end{figure}
Closing prose.
\end{document}` },
  { format: "typst", selector: ".pm-frame-source-editor", source: "Anchor prose.\n\n#block[\n  Original words.\n]\n\nClosing prose.\n" },
  { format: "markdown", selector: ".pm-object-editor", source: "Anchor prose.\n\n```{=html}\n<b>Original words.</b>\n```\n\nClosing prose.\n" },
  { format: "quarto", selector: ".pm-object-editor", source: "---\ntitle: Keyboard access\nformat: html\n---\n\nAnchor prose.\n\n```{r}\n# Original words.\nx <- 1\n```\n\nClosing prose.\n" },
];

export async function runCases(page) {
  const failures = [];
  for (const { format, selector, source } of cases) {
    await page.evaluate(([name, text]) => window.mountCustomPaper(name, text), [format, source]);
    const action = page.locator(".pm-frame-action");
    await action.first().waitFor();
    assert.equal(await action.count(), 1, `${format}: exactly one frame action`);
    assert.equal(await action.first().evaluate(el => el.tagName), "BUTTON", `${format}: action is a BUTTON`);
    assert(((await action.first().getAttribute("aria-label")) ?? "").trim(), `${format}: action has a label`);
    assert(await action.first().evaluate(el => el.tabIndex >= 0), `${format}: action is tabbable`);

    // Step 2: Tab reaches the action without editing.
    await page.evaluate(() => window.caretAt("Anchor prose", 3));
    const origin = await page.evaluate(() => window.selectionRange());
    let reached = false;
    for (let i = 0; i < 8 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate(() => !!document.activeElement?.matches(".pm-frame-action"));
    }
    if (!reached) {
      failures.push(`${format}: Tab did not reach .pm-frame-action in 8 presses`);
      await action.first().focus();
    }
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: Tab must not edit`);

    // Step 3: Enter opens the dialog with focus in its textarea.
    await page.keyboard.press("Enter");
    const dialog = page.locator(`${selector}[open]`);
    await dialog.waitFor();
    assert(await page.evaluate(sel => document.activeElement === document.querySelector(`${sel}[open] textarea`), selector), `${format}: focus in textarea`);
    assert(((await dialog.getAttribute("aria-label")) ?? "").trim(), `${format}: dialog has a label`);
    assert((await dialog.locator("textarea").inputValue()).includes("Original words."), `${format}: textarea holds source`);

    // Step 4: Escape closes without editing and restores the selection.
    await page.keyboard.press("Escape");
    await page.locator(selector).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: Escape keeps source`);
    assert.equal(await page.locator(".pm-app-recovery").count(), 0, `${format}: no recovery banner`);
    assert(await page.evaluate(() => !!document.activeElement?.closest(".pm-paper")), `${format}: focus back in paper`);
    const restored = await page.evaluate(() => window.selectionRange());
    try { assert.deepEqual(restored, origin); } catch { failures.push(`${format}: Escape selection ${restored} != origin ${origin}`); }

    // Step 5: Space opens from the action; keyboard edit and Control+Enter commit.
    await action.first().focus();
    await page.keyboard.press("Space");
    const open = page.locator(`${selector}[open]`);
    await open.waitFor();
    const draft = (await open.locator("textarea").inputValue()).replace("Original", "Revised");
    await page.keyboard.insertText(draft);
    await page.keyboard.press("Control+Enter");
    await page.locator(selector).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.currentText()), source.replace("Original", "Revised"), `${format}: keyboard edit applied`);
  }
  assert.deepEqual(failures, []);
}
