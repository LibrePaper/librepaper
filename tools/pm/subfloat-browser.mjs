import assert from "node:assert/strict";

const source = `\\documentclass{article}
\\usepackage{graphicx}
\\usepackage{subfig}
\\begin{document}

\\begin{figure}
\\centering
\\subfloat[Panel one list entry][Panel one caption]{\\includegraphics[width=0.45\\linewidth]{effects.svg}}
\\hfill
\\subfloat[Panel two list entry][Panel two caption]{\\includegraphics[width=0.45\\linewidth]{effects.svg}}
\\caption{Overall result}
\\end{figure}

\\end{document}
`;

export async function checkSubfloat(page) {
  await page.evaluate(text => window.mountCustomPaper("latex", text), source);
  const figure = page.locator(".ProseMirror .pm-figure-subfloat");
  await figure.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "subfloat source is preserved on mount");

  const gallery = figure.locator(":scope > .pm-figure-images");
  await gallery.waitFor({ state: "visible" });
  const alignment = await gallery.evaluate(element => {
    const cells = [...element.querySelectorAll(":scope > .pm-figure-image-cell")];
    const rects = cells.map(cell => {
      const rect = cell.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width };
    });
    return { display: getComputedStyle(element).display, columns: getComputedStyle(element).gridTemplateColumns, rects };
  });
  assert.equal(alignment.display, "grid", "subfloat panels use a grid for alignment");
  assert.equal(alignment.rects.length, 2, "both subfloat panels have their own aligned cell");
  assert(alignment.rects[0].width > 0 && alignment.rects[1].width > 0, "both panel cells have visible width");
  assert(alignment.rects[1].left > alignment.rects[0].left, "the second panel is laid out beside the first");
  assert(Math.abs(alignment.rects[1].top - alignment.rects[0].top) < 2, "both panels share a row");

  const captions = figure.locator(":scope > .pm-caption p");
  await captions.first().waitFor({ state: "visible" });
  assert.deepEqual(await captions.allTextContents(), ["Panel one caption", "Panel two caption", "Overall result"], "visible panel and main captions are in panel order");
  await captions.first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" revised");
  const edited = source.replace("[Panel one caption]", "[Panel one caption revised]");
  assert.equal(await page.evaluate(() => window.currentText()), edited, "typing edits the visible panel caption while preserving its list entry");
  assert(edited.includes("[Panel one list entry][Panel one caption revised]"), "the panel's separate list-of-figures entry remains unchanged");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "undo restores exact subfloat source and list entry");
}
