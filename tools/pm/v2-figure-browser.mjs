import assert from "node:assert/strict";

/** Existing prosemirror-browser app harness, with a real project asset callback. */
export async function checkV2Figure(page) {
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const mount = async (format, source) => {
    await page.evaluate(async ({ format, source }) => {
      window.figureAssetRequests = [];
      await window.mountCustomPaper(format, source, "default", { imageUrl: async path => {
        window.figureAssetRequests.push(path);
        return path === "images/chart.svg"
          ? "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='80'%3E%3Crect width='160' height='80' fill='teal'/%3E%3C/svg%3E"
          : null;
      } });
    }, { format, source });
    await page.locator(".pmv2-figure").waitFor({ state: "visible" });
    await sourceIs(source);
  };
  const caret = async (text, offset, exact = false) => {
    const point = await page.evaluate(({ text, offset, exact }) => {
      const view = document.querySelector(".pm-paper").pmV2.view;
      let position = null;
      view.state.doc.descendants((node, at) => {
        if (node.isText && (exact ? node.text === text : node.text.includes(text))) position = at + node.text.indexOf(text) + offset;
      });
      if (position == null) return null;
      const rect = view.coordsAtPos(position);
      return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    }, { text, offset, exact });
    assert.equal(Boolean(point), true);
    await page.mouse.click(point.x, point.y);
  };
  const withCaption = "Intro.\n\n![The demo chart](images/chart.svg)\n\n*The demo chart, loaded as a relative project asset.*";
  await mount("markdown", withCaption);
  const captionedFigure = page.locator(".pmv2-figure");
  const description = captionedFigure.locator("figcaption");
  await captionedFigure.getByRole("img", { name: "The demo chart" }).waitFor();
  await caret("Intro.", 1);
  assert.equal(await description.isVisible(), true);
  assert.equal(await description.innerText(), "The demo chart");
  assert.equal(await page.locator(".pmv2-content > p > em").innerText(), "The demo chart, loaded as a relative project asset.");
  await captionedFigure.hover();
  assert.equal(await description.isVisible(), true);
  await caret("The demo chart", 8, true);
  await page.keyboard.type("X");
  await sourceIs(withCaption.replace("demo chart]", "demoX chart]"));
  assert.equal(await captionedFigure.locator("img").getAttribute("alt"), "The demoX chart");
  assert.equal(await description.innerText(), "The demoX chart");
  await caret("Intro.", 1);
  const captionedFigurePencil = captionedFigure.getByRole("button");
  await captionedFigurePencil.focus();
  await page.keyboard.press("Enter");
  const captionedFigureOverlay = page.locator(".pmv2-source-overlay");
  assert.equal(await captionedFigureOverlay.locator("textarea").inputValue(), "![The demoX chart](images/chart.svg)");
  await captionedFigureOverlay.locator('[data-pmv2-object="cancel"]').click();

  await mount("quarto", withCaption);
  await page.locator(".pmv2-figure figcaption").waitFor({ state: "visible" });
  assert.equal(await page.locator(".pmv2-figure figcaption").innerText(), "The demo chart");

  for (const format of ["markdown", "quarto"]) {
    const figure = "![A clear caption](images/chart.svg){#fig-careful width=50%}";
    const source = `Before stays.\n\n${figure}\n\nAfter stays.`;
    await mount(format, source);
    const frame = page.locator(".pmv2-figure"), image = frame.locator("img");
    await image.waitFor({ state: "visible" });
    assert.equal(await image.evaluate(element => element.complete && element.naturalWidth > 0), true);
    assert.equal(await image.evaluate(element => element.style.width), "50%");
    assert.equal(await frame.locator("figcaption").innerText(), "A clear caption");
    assert.deepEqual(await page.evaluate(() => window.figureAssetRequests), ["images/chart.svg"]);
    await image.evaluate(element => { window.originalFigureImage = element; });
    await caret("clear", 2);
    await page.keyboard.type("X");
    const first = source.replace("clear", "clXear");
    await sourceIs(first);
    await caret("caption", 7);
    await page.keyboard.type("Y");
    const second = first.replace("caption", "captionY");
    await sourceIs(second);
    assert.equal(await image.evaluate(element => element === window.originalFigureImage), true,
      "caption edits retain the loaded figure image");
    assert.deepEqual(await page.evaluate(() => window.figureAssetRequests), ["images/chart.svg"]);
    const pencil = frame.locator(".pmv2-figure-source");
    assert.equal(await pencil.evaluate(element => element.getBoundingClientRect().right <= element.parentElement.getBoundingClientRect().left + 1), true);
    await pencil.click();
    const overlay = page.locator(".pmv2-source-overlay");
    assert.equal(await overlay.locator("textarea").inputValue(), figure.replace("clear", "clXear").replace("caption", "captionY"));
    await overlay.locator('[data-pmv2-object="cancel"]').click();
    await sourceIs(second);
    await pencil.click();
    await overlay.locator("textarea").fill(figure.replace("clear", "clXear").replace("caption", "captionY").replace("chart.svg", "missing.svg"));
    await overlay.locator('[data-pmv2-object="apply"]').click();
    const missing = second.replace("chart.svg", "missing.svg");
    await sourceIs(missing);
    await frame.locator(".pmv2-figure-missing").waitFor({ state: "visible" });
    assert.equal(await image.isVisible(), false);
    await caret("captionY", 8);
    await page.keyboard.type("Z");
    await sourceIs(missing.replace("captionY", "captionYZ"));

    // A relative path escaping the project does not reach the asset callback.
    await mount(format, "![Still editable](../outside.svg){width=240px}\n\nAfter.");
    await page.locator(".pmv2-figure-missing").waitFor({ state: "visible" });
    assert.deepEqual(await page.evaluate(() => window.figureAssetRequests), []);
    await caret("editable", 8);
    await page.keyboard.type("X");
    await sourceIs("![Still editableX](../outside.svg){width=240px}\n\nAfter.");
  }

  const included = "![An included chart](images/chart.svg)";
  await page.evaluate(async source => {
    const requested = [];
    window.figureAssetRequests = requested;
    await window.mountCustomPaper("quarto", "{{< include parts/charts.qmd >}}", "default", {
      figureEntry: "paper.qmd",
      imageUrl: async path => {
        requested.push(path);
        return path === "images/chart.svg"
          ? "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='80'%3E%3Crect width='160' height='80' fill='teal'/%3E%3C/svg%3E"
          : null;
      },
    });
    await window.showTestFile(window.addTestFile("parts/charts.qmd", source), "quarto");
  }, included);
  await page.locator(".pmv2-figure img").waitFor({ state: "visible" });
  assert.deepEqual(await page.evaluate(() => window.figureAssetRequests), ["images/chart.svg"]);
  await sourceIs(included);

  const source = "![A run figure](../images/run-chart.svg)";
  try {
    await page.evaluate(source => window.mountCustomPaper("quarto", source, "default", {
      figureEntry: "chapters/paper.qmd",
      resultsFiles: entry => window.readQuartoResults(entry)?.files ?? null,
      imageUrl: (path, entry) => {
        const file = window.readQuartoResults(entry)?.files.find(file => file.path === path);
        return file ? "data:image/svg+xml;base64," + file.base64 : null;
      },
    }), source);
    const figure = page.locator(".pmv2-figure");
    const image = figure.locator("img");
    await figure.locator(".pmv2-figure-missing").waitFor({ state: "visible" });
    await image.evaluate(element => { window.originalFigureImage = element; });
    await page.evaluate(() => window.saveQuartoResults("paper.qmd", {
      path: "paper.qmd",
      cells: [],
      files: [{
        path: "images/run-chart.svg",
        base64: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><rect width="160" height="80" fill="teal"/></svg>'),
      }],
    }));
    await image.waitFor({ state: "visible" });
    assert.equal(await image.evaluate(element => element === window.originalFigureImage && element.naturalWidth > 0), true);
    await sourceIs(source);
    const previousUrl = await image.getAttribute("src");
    await page.evaluate(() => window.saveQuartoResults("paper.qmd", {
      path: "paper.qmd", cells: [], files: [{
        path: "images/run-chart.svg",
        base64: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><rect width="240" height="80" fill="orange"/></svg>'),
      }],
    }));
    await page.waitForFunction(previous => {
      const image = document.querySelector(".pmv2-figure img");
      return image.getAttribute("src") !== previous && !image.hidden && image.naturalWidth === 240;
    }, previousUrl);
    assert.equal(await image.evaluate(element => element === window.originalFigureImage), true);
    await sourceIs(source);
    await page.evaluate(() => window.saveQuartoResults("paper.qmd", {
      path: "paper.qmd", cells: [], files: [],
    }));
    await figure.locator(".pmv2-figure-missing").waitFor({ state: "visible" });
    assert.equal(await image.isVisible(), false);
    await sourceIs(source);
  } finally {
    await page.evaluate(() => window.saveQuartoResults("paper.qmd", null));
  }
}
