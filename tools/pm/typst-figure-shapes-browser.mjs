import assert from "node:assert/strict";

const source = `#figure(circle(radius: 10pt), caption: [Circle.])

#figure(rect(width: 60%), caption: [Wide rectangle.])

#figure(rect(width: 3cm, height: 2cm), caption: [Measured rectangle.])`;

export async function checkTypstFigureShapes(page) {
  await page.evaluate(value => window.mountCustomPaper("typst", value), source);
  const figures = page.locator(".pm-paper .pm-figure");
  await figures.first().waitFor();
  assert.equal(await figures.count(), 3, "all three literal shapes remain figures");
  assert.deepEqual(await figures.locator(".pm-typst-figure-shape").evaluateAll(nodes => nodes.map(node => node.localName)), ["svg", "svg", "svg"]);
  assert.deepEqual(await figures.locator("figcaption").allTextContents(), ["Circle.", "Wide rectangle.", "Measured rectangle."]);

  const dimensions = await figures.locator(".pm-typst-figure-shape").evaluateAll(nodes => nodes.map(node => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height };
  }));
  assert(Math.abs(dimensions[0].width - dimensions[0].height) < 1, "circle uses equal rendered dimensions");
  assert(dimensions[1].width > dimensions[2].width * 1.5, "percentage width scales relative to the figure column");
  assert(dimensions[2].height > 0 && dimensions[2].width > dimensions[2].height, "explicit dimensions render with a rectangular shape");

  await figures.nth(1).locator(":scope > .pm-frame-action").click();
  const dialog = page.locator("dialog.pm-frame-source-editor");
  await dialog.waitFor();
  const input = dialog.locator("textarea");
  const original = await input.inputValue();
  const edited = original.replace("rect(width: 60%)", "rect(width: 40%)");
  assert.notEqual(edited, original, "the native shape width is available in source");
  await input.fill(edited);
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  const expected = source.replace("rect(width: 60%)", "rect(width: 40%)");
  await page.waitForFunction(value => window.currentText() === value, expected);
  const resized = await page.locator(".pm-paper .pm-figure").nth(1).locator(".pm-typst-figure-shape").boundingBox();
  assert(Math.abs(resized.width / dimensions[1].width - 2 / 3) < 0.03, "source width edit updates the rendered shape geometry");
  const actualRect = await page.locator(".pm-paper .pm-figure").nth(2).locator(".pm-typst-figure-shape").evaluate(svg => {
    const svgBox = svg.getBoundingClientRect();
    const rect = svg.querySelector("rect");
    const { x, y, width, height } = rect.getBBox();
    const matrix = rect.getScreenCTM();
    const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([px, py]) => {
      const point = svg.createSVGPoint();
      point.x = px;
      point.y = py;
      return point.matrixTransform(matrix);
    });
    const xs = corners.map(point => point.x), ys = corners.map(point => point.y);
    return {
      svg: { width: svgBox.width, height: svgBox.height },
      // getBBox measures the shape geometry without browser-specific stroke
      // expansion; the screen matrix converts that fill box to CSS pixels.
      rect: { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) },
    };
  });
  const rectFitsSvg = Math.abs(actualRect.rect.width - actualRect.svg.width) <= 0.1 &&
    Math.abs(actualRect.rect.height - actualRect.svg.height) <= 0.1;
  assert(rectFitsSvg,
    `rectangle outline should fill its SVG viewport (svg ${actualRect.svg.width}×${actualRect.svg.height}; rect ${actualRect.rect.width}×${actualRect.rect.height})`);
  assert.equal(await page.locator(".pm-paper .pm-figure").nth(1).locator("figcaption").innerText(), "Wide rectangle.");
}
