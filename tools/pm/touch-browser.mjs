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
  const originalViewport = page.viewportSize();
  if (!originalViewport) throw new Error("Dialog fit case needs a fixed page viewport");
  for (const format of Object.keys(samples)) {
    await page.setViewportSize({ width: 320, height: 400 });
    await page.evaluate(([f, source]) => window.mountCustomPaper(f, source), [format, samples[format].source]);
    const action = page.locator(".pm-frame-action").first();
    await action.waitFor();
    await action.focus();
    await page.keyboard.press("Enter");
    const dialog = page.locator(".pm-frame-source-editor[open], .pm-object-editor[open]");
    await dialog.waitFor();
    const fit = await dialog.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    assert(fit.left >= 0 && fit.right <= 320 && fit.top >= 0 && fit.bottom <= 400, `${format}: dialog fits 320x400 viewport: ${JSON.stringify(fit)}`);
    assert(fit.scrollWidth <= fit.clientWidth, `${format}: dialog has no horizontal overflow`);
    const textarea = dialog.locator("textarea");
    assert(await textarea.evaluate(el => el === document.activeElement && el.matches(":focus-visible") && parseFloat(getComputedStyle(el).outlineWidth) > 0), `${format}: keyboard-focused textarea has visible focus indicator`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.setViewportSize(originalViewport);
  }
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

    const wrappedFigure = String.raw`\documentclass{article}
\begin{document}
Text before the wrapped figure.

\begin{wrapfigure}{r}{0.4\textwidth}
  \includegraphics[width=\linewidth]{plot.svg}
  \caption{A wrapped figure caption.}
\end{wrapfigure}

This paragraph follows the wrapped figure and remains readable on a narrow page.
\end{document}`;
    await mobile.evaluate(source => window.mountCustomPaper("latex", source), wrappedFigure);
    const wrapped = mobile.locator(".pm-figure-wrapfigure-right");
    await wrapped.waitFor();
    const wrappedAction = wrapped.locator(":scope > .pm-frame-action");
    const wrappedGeometry = await wrappedAction.evaluate(button => {
      const frame = button.closest("figure");
      const content = frame.closest(".pm-content");
      const action = button.getBoundingClientRect();
      const figure = frame.getBoundingClientRect();
      const contentBox = content.getBoundingClientRect();
      return { action: { left: action.left, right: action.right, width: action.width, height: action.height },
        figure: { width: figure.width, float: getComputedStyle(frame).float },
        content: { left: contentBox.left, right: contentBox.right },
        viewport: innerWidth, pageWidth: document.documentElement.scrollWidth };
    });
    assert.equal(wrappedGeometry.figure.float, "none", `wrapped figures stop floating on a narrow paper: ${JSON.stringify(wrappedGeometry)}`);
    assert(wrappedGeometry.figure.width <= wrappedGeometry.content.right - wrappedGeometry.content.left + 1, `wrapped figure fits the paper: ${JSON.stringify(wrappedGeometry)}`);
    assert(wrappedGeometry.action.left >= 0 && wrappedGeometry.action.right <= wrappedGeometry.viewport, `wrapped figure pencil stays visible in the left gutter: ${JSON.stringify(wrappedGeometry)}`);
    assert(wrappedGeometry.action.width >= 24 && wrappedGeometry.action.height >= 24, `wrapped figure pencil has a touch target: ${JSON.stringify(wrappedGeometry)}`);
    assert(wrappedGeometry.action.right <= wrappedGeometry.content.left + 1, `wrapped figure pencil does not cover prose: ${JSON.stringify(wrappedGeometry)}`);
    assert(wrappedGeometry.pageWidth <= wrappedGeometry.viewport, `wrapped figure does not widen the page: ${JSON.stringify(wrappedGeometry)}`);
    await wrappedAction.tap();
    const wrappedDialog = mobile.locator(".pm-frame-source-editor[open]");
    await wrappedDialog.waitFor();
    assert((await wrappedDialog.locator("textarea").inputValue()).includes("A wrapped figure caption."));
    await wrappedDialog.getByRole("button", { name: "Cancel", exact: true }).tap();

    const mobileTableSource = "| A | B | C | D | E | F | G |\n| --- | --- | --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 | 6 | finalcell |\n";
    await mobile.evaluate(source => window.mountCustomPaper("markdown", source), mobileTableSource);
    const tableFrame = mobile.locator(".pm-table-frame");
    const tableAction = tableFrame.locator(":scope > .pm-frame-action");
    await tableAction.waitFor();
    const tableGeometry = await tableAction.evaluate(button => {
      const frame = button.closest(".pm-table-frame");
      const action = button.getBoundingClientRect();
      const table = frame.querySelector("table").getBoundingClientRect();
      return { action: { left: action.left, right: action.right, width: action.width, height: action.height },
        table: { left: table.left, right: table.right }, viewport: innerWidth };
    });
    assert(tableGeometry.action.left >= 0 && tableGeometry.action.right <= tableGeometry.viewport, `table pencil stays visible in the left gutter: ${JSON.stringify(tableGeometry)}`);
    assert(tableGeometry.action.width >= 24 && tableGeometry.action.height >= 24, `table pencil has a touch target: ${JSON.stringify(tableGeometry)}`);
    assert(tableGeometry.action.right <= tableGeometry.table.left + 1, `table pencil does not cover a cell: ${JSON.stringify(tableGeometry)}`);
    await tableAction.tap();
    const tableDialog = mobile.locator(".pm-frame-source-editor[open]");
    await tableDialog.waitFor();
    assert((await tableDialog.locator("textarea").inputValue()).includes("finalcell"));
    await tableDialog.getByRole("button", { name: "Cancel", exact: true }).tap();
  } finally { await context.close(); }

  const tableSource = "| A | B | C | D | E | F | G |\n| --- | --- | --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 | 6 | finalcell |\n";
  await page.setViewportSize(originalViewport);
  await page.evaluate(source => window.mountCustomPaper("markdown", source), tableSource);
  const scroll = page.locator(".pm-app-scroll");
  await scroll.evaluate(el => { el.style.width = "320px"; el.style.maxWidth = "320px"; });
  const table = page.locator(".ProseMirror table.pm-table-grid");
  await table.waitFor();
  const geometry = await table.evaluate(el => ({
    scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
    pageWidth: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
    overflowX: getComputedStyle(el).overflowX,
  }));
  assert.equal(geometry.overflowX, "auto");
  assert(geometry.scrollWidth > geometry.clientWidth, `seven-column table scrolls locally: ${JSON.stringify(geometry)}`);
  assert(geometry.pageWidth <= geometry.viewport, `table does not widen the page: ${JSON.stringify(geometry)}`);
  const target = "finalcell";
  await page.evaluate(text => window.caretAt(text, text.length), target);
  await page.keyboard.type(" x");
  assert.equal(await page.evaluate(() => window.currentText()), tableSource.replace(target, `${target} x`));
}
