import assert from "node:assert/strict";

/** App harness: literal LaTeX and nested native Typst captions remain editable. */
export async function checkV2FigureTex(page) {
  await page.evaluate(() => {
    const url = new URL(location.href); url.searchParams.set("visual", "v2"); history.replaceState(null, "", url);
  });
  for (const [format, figure] of [
    ["latex", String.raw`\begin{figure}[ht]
\centering
\includegraphics[width=.5\textwidth]{images/chart.svg}
\caption{A clear caption}
\label{fig:kept}
\end{figure}`],
    ["typst", '#figure(image("images/chart.svg", width: 50%), caption: [#align(center)[A clear caption]]) <fig-kept>'],
  ]) {
    const source = `Before.\n\n${figure}\n\nAfter.`;
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default", {
      imageUrl: async () => "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='60'/%3E",
    }), { format, source });
    const frame = page.locator(".pmv2-figure");
    await frame.waitFor({ state: "visible" });
    await frame.locator("img").waitFor({ state: "visible" });
    const point = await page.evaluate(() => {
      const view = document.querySelector(".pm-paper").pmV2.view;
      let position = null;
      view.state.doc.descendants((node, at) => { if (node.isText && node.text.includes("clear")) position = at + node.text.indexOf("clear") + 2; });
      const rect = view.coordsAtPos(position);
      return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    });
    await page.mouse.click(point.x, point.y);
    await page.keyboard.type("X");
    const expected = source.replace("clear", "clXear");
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    await frame.locator(".pmv2-figure-source").click();
    const overlay = page.locator(".pmv2-source-overlay");
    assert.equal(await overlay.locator("textarea").inputValue(), figure.replace("clear", "clXear"));
    await overlay.locator('[data-pmv2-object="cancel"]').click();
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  }
}
