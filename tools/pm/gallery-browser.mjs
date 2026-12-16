import assert from "node:assert/strict";

const source = String.raw`\documentclass{article}
\begin{document}
\begin{figure}
  \centering
  \subcaptionbox{Lower income}[.45\linewidth]{\includegraphics[width=\linewidth]{effects.svg}}
  \hfill
  \subcaptionbox{Higher income}[.45\linewidth]{\includegraphics[width=\linewidth]{effects.svg}}
  \caption{Savings rates by income group.}
\end{figure}
\end{document}`;

export async function checkFigureGallery(page) {
  await page.evaluate(value => window.mountCustomPaper("latex", value), source);
  const figure = page.locator(".pm-figure-subcaptionbox");
  const images = figure.locator(".pm-figure-images img");
  const captions = figure.locator("figcaption > p");
  await figure.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll(".pm-figure-subcaptionbox .pm-figure-images img")]
    .every(image => image.complete && image.naturalWidth > 0));
  assert.equal(await images.count(), 2, "both subcaption images are rendered");
  assert.equal(await captions.count(), 3, "each image caption and the overall title stay editable");
  assert.equal(await captions.nth(0).innerText(), "Lower income");
  assert.equal(await captions.nth(1).innerText(), "Higher income");
  assert.equal(await captions.nth(2).innerText(), "Savings rates by income group.");
  assert.equal(await figure.locator("figcaption").getAttribute("data-main-caption"), "true");

  const alignment = await figure.evaluate(element => {
    const imageRects = [...element.querySelectorAll(".pm-figure-image-cell img")].map(image => image.getBoundingClientRect().toJSON());
    const captionRects = [...element.querySelectorAll("figcaption > p")].slice(0, 2).map(caption => caption.getBoundingClientRect().toJSON());
    const overall = element.querySelector("figcaption > p:last-child").getBoundingClientRect().toJSON();
    return { imageRects, captionRects, overall };
  });
  for (let index = 0; index < 2; index++) {
    assert(Math.abs(alignment.imageRects[index].left - alignment.captionRects[index].left) < 2, `image ${index + 1} aligns with its caption`);
    assert(Math.abs(alignment.imageRects[index].width - alignment.captionRects[index].width) < 2, `image ${index + 1} and caption share a column width`);
  }
  assert(alignment.overall.y > Math.max(...alignment.captionRects.map(rect => rect.bottom)), "the overall title appears below both panel captions");

  await figure.locator(":scope > .pm-frame-action").click();
  const dialog = page.locator("dialog.pm-frame-source-editor");
  await dialog.waitFor();
  const input = dialog.locator("textarea");
  const original = await input.inputValue();
  assert(original.includes("subcaptionbox") && original.includes("Savings rates by income group."));
  const edited = original.replace("width=\\linewidth", "width=.4\\linewidth");
  assert.notEqual(edited, original, "the first image has an editable native width option");
  await input.fill(edited);
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  const expected = source.replace("width=\\linewidth", "width=.4\\linewidth");
  await page.waitForFunction(value => window.currentText() === value, expected);
  assert.equal(await images.nth(0).evaluate(image => image.style.width), "40%");
  assert.equal(await images.nth(1).evaluate(image => image.style.width), "100%");

  await page.locator(".pm-paper .ProseMirror").focus();
  await page.keyboard.press("Control+z");
  await page.waitForFunction(value => window.currentText() === value, source);
  assert.equal(await page.locator(".pm-figure-subcaptionbox img").nth(0).evaluate(image => image.style.width), "100%");
  assert.equal(await page.locator(".pm-figure-subcaptionbox img").nth(1).evaluate(image => image.style.width), "100%");
}
