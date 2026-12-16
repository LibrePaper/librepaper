import assert from "node:assert/strict";

const samples = {
  latex: { source: String.raw`\documentclass{article}
\begin{document}
Anchor prose.
\begin{figure}
\includegraphics[width=.5\linewidth]{plot.pdf}
\caption{Original words.}
\end{figure}
Closing prose.
\end{document}`, needle: "Anchor prose." },
  typst: { source: "Anchor prose.\n\n#figure(image(\"plot.png\"), caption: [Original words.])\n\nClosing prose.", needle: "Anchor prose." },
  markdown: { source: "Anchor prose.\n\n```{=html}\n<b>Original words.</b>\n```\n\nClosing prose.", needle: "Anchor prose." },
  quarto: { source: "---\ntitle: Touch\n---\n\nAnchor prose.\n\n```{r}\nx <- 1\n```\n\nClosing prose.", needle: "Anchor prose." },
};

export async function runCases(page) {
  const browser = page.context().browser();
  assert(browser, "Touch cases need a browser-backed Playwright page");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mobile = await context.newPage();
  try {
    mobile.setDefaultTimeout(5000);
    await mobile.goto(page.url());
    await mobile.evaluate(() => { const meta = document.createElement("meta"); meta.name = "viewport"; meta.content = "width=device-width, initial-scale=1"; document.head.append(meta); });
    await mobile.waitForFunction(() => window.innerWidth === 390);
    await mobile.waitForFunction(() => !!window.mountCustomPaper);
    for (const [format, { source, needle }] of Object.entries(samples)) {
      await mobile.evaluate(([f, text]) => window.mountCustomPaper(f, text), [format, source]);
      const editor = mobile.locator(".ProseMirror");
      await editor.getByText(needle, { exact: false }).tap();
      await mobile.evaluate(text => window.caretAt(text, text.length), needle);
      await mobile.keyboard.type(" x");
      assert.equal(await mobile.evaluate(() => window.currentText()), source.replace(needle, needle + " x"), `${format}: touch edit preserves exact source`);
      await mobile.getByRole("button", { name: "Undo", exact: true }).tap();
      await mobile.waitForFunction(expected => window.currentText() === expected, source);
      assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${format}: no horizontal document overflow`);

      const action = mobile.locator(".pm-frame-action").first();
      await action.waitFor();
      assert.equal(await action.evaluate(el => el.tagName), "BUTTON", `${format}: pencil uses button role`);
      assert((await action.getAttribute("aria-label"))?.trim(), `${format}: pencil has accessible name`);
      await action.tap();
      const dialog = mobile.locator(".pm-frame-source-editor[open], .pm-object-editor[open]");
      await dialog.waitFor();
      await dialog.locator("button").last().tap();
      await dialog.waitFor({ state: "detached" });
      await action.focus();
      assert(await action.evaluate(el => el === document.activeElement), `${format}: pencil has visible keyboard focus target`);
      console.log(`Touch ${format}: edit, undo, no overflow, labeled pencil open/close, keyboard focus`);
    }
  } finally { await context.close(); }
}
