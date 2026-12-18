import assert from "node:assert/strict";

/** Exercise protected source controls on the standalone V2 page. */
export async function checkV2Pencil(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const mount = source => page.evaluate(text => window.pmV2Demo.mount("latex", text), source);
  const dialog = page.locator(".pmv2-source-overlay");
  const cancelSource = async (expected, source, label) => {
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator("textarea").inputValue(), expected, label);
    await dialog.locator('[data-pmv2-object="cancel"]').click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), source, label);
  };

  const formula = String.raw`\[ x^2 \]`;
  const code = String.raw`\begin{verbatim}
print("keep source")
\end{verbatim}`;
  const source = `Before.\n\n${formula}\n\n${code}\n\nAfter.`;
  const viewport = page.viewportSize();
  try {
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await mount(source);
      const blocks = [
        [page.locator(".pmv2-rendered-display"), formula, "formula"],
        [page.locator("pre.pmv2-opaque").filter({ hasText: 'print("keep source")' }), code, "code"],
      ];
      for (const [block, expected, kind] of blocks) {
        await block.scrollIntoViewIfNeeded();
        const box = await block.boundingBox();
        assert.ok(box, `${width}px: ${kind} is visible`);
        // Click the gutter outside the block itself, including when the pencil is CSS-generated.
        await page.mouse.click(box.x - 13, box.y + 13);
        await cancelSource(expected, source, `${width}px: ${kind} gutter opens the complete block`);
      }
    }
  } finally {
    if (viewport) await page.setViewportSize(viewport);
  }

  const preamble = "\\documentclass{article}\n\\usepackage{amsmath}\n";
  const document = preamble + String.raw`\title{A guide to \LaTeX}
\begin{document}
\maketitle

Written with \TeX{} tools.
\end{document}
`;
  await mount(document);
  const logos = page.locator(".pmv2-content .pmv2-latex-logo");
  assert.deepEqual(await logos.allTextContents(), ["LaTeX", "TeX"]);
  for (const [index, command] of [String.raw`\LaTeX`, String.raw`\TeX{}`].entries()) {
    await logos.nth(index).click();
    await cancelSource(command, document, `${command} opens its exact command spelling`);
  }
  const pill = page.getByRole("button").and(page.locator(".pmv2-source-pill"));
  await pill.click();
  await cancelSource(preamble, document, "preamble button opens the complete preamble");
  for (const key of ["Enter", "Space"]) {
    await pill.press(key);
    await cancelSource(preamble, document, `${key} on the preamble button opens the complete preamble`);
    await logos.nth(1).press(key);
    await cancelSource(String.raw`\TeX{}`, document, `${key} on an inline object opens its exact spelling`);
  }
}
