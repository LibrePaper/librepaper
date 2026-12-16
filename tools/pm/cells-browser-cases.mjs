import assert from "node:assert/strict";

/** Browser regressions for Quarto cell editing, option fidelity and saved output. */
export async function checkQuartoCells(page) {
  const source = `---\ntitle: Cell editing\nformat: html\n---\n\nBefore stays.\n\n\`\`\`{r, label=demo}\n#| echo: false\nx <- 1\n\`\`\`\n\n\`\`\`{python}\nprint("second cell")\n\`\`\`\n\nAfter stays.\n`;
  const savedResults = {
    version: 1,
    path: "main.qmd",
    cells: [{ fingerprint: "older-code", label: "demo", html: "<p>Previously generated output</p>" }],
  };
  await page.evaluate(({ text, results }) => {
    return window.mountCustomPaper("quarto", text, "default", {
      visual: true,
      quartoResults: () => results,
      resultsRevision: "old-run",
    });
  }, { text: source, results: savedResults });

  const cells = page.locator(".pm-quarto-cell");
  await cells.nth(0).waitFor();
  assert.equal(await cells.count(), 2, "both executable fences are editable cells");
  const output = cells.nth(0).locator(".pm-quarto-cell-rendered");
  await output.waitFor();
  assert.match(await output.innerText(), /Previously generated output/);
  assert.equal(await cells.nth(0).locator(".pm-quarto-cell-rendered").evaluate(el => el.classList.contains("pm-quarto-cell-stale")), true);

  const headerOptions = cells.nth(0).locator(".pm-quarto-cell-header-options");
  await headerOptions.fill(", label=demo, echo=TRUE");
  let expected = source.replace("{r, label=demo}", "{r, label=demo, echo=TRUE}");
  assert.equal(await page.evaluate(() => window.currentText()), expected, "fence options edit only the option bytes");

  const cellOptions = cells.nth(0).locator(".pm-quarto-cell-options");
  await cellOptions.fill("#| echo: true\n");
  expected = expected.replace("#| echo: false\n", "#| echo: true\n");
  assert.equal(await page.evaluate(() => window.currentText()), expected, "#| options remain separate from editable code");

  const code = cells.nth(0).locator(".pm-quarto-cell-code .cm-content");
  await code.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("x <- 2");
  expected = expected.replace("x <- 1\n", "x <- 2\n");
  assert.equal(await page.evaluate(() => window.currentText()), expected, "body edits preserve both fence and option source");
  await output.waitFor();
  assert.equal(await page.evaluate(() => window.currentText()), expected, "editing a cell never executes it or changes unrelated prose");

  await page.locator(".pm-quarto-cell-frame > .pm-frame-action").first().click();
  const inspector = page.locator(".pm-object-editor textarea");
  await inspector.waitFor();
  assert.match(await inspector.inputValue(), /```\{r, label=demo, echo=TRUE\}/);
  assert.match(await inspector.inputValue(), /x <- 2/);
  await inspector.fill((await inspector.inputValue()).replace("x <- 2", "x <- 33"));
  await inspector.press("Control+Enter");
  assert.equal(await page.evaluate(() => window.currentText()), expected.replace("x <- 2", "x <- 33"));

  const captionSource = `---\ntitle: Caption editing\nformat: html\n---\n\nBefore stays.\n\n\`\`\`{r}\n#| echo: true\n#| fig-cap: "Caption repeated"\ncat("Caption repeated")\n\`\`\`\n\nAfter stays.\n`;
  await page.evaluate(text => window.mountCustomPaper("quarto", text, "default", { visual: true }), captionSource);
  const captionCell = page.locator(".pm-quarto-cell-frame");
  const cellCaption = captionCell.locator(".pm-quarto-cell-caption p");
  await cellCaption.waitFor();
  assert.equal(await cellCaption.innerText(), "Caption repeated");
  await cellCaption.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Space");
  await page.keyboard.type("edited");
  let captionExpected = captionSource.replace('fig-cap: "Caption repeated"', 'fig-cap: "Caption repeated edited"');
  assert.equal(await page.evaluate(() => window.currentText()), captionExpected, "caption edits target the caption value, not its identical body text");

  await captionCell.locator(".pm-quarto-cell-options").fill("#| echo: false\n#| fig-cap: \"Caption repeated edited\"\n");
  captionExpected = captionExpected.replace("#| echo: true\n", "#| echo: false\n");
  assert.equal(await page.evaluate(() => window.currentText()), captionExpected, "option edits preserve the refreshed caption child");
  const captionCode = captionCell.locator(".pm-quarto-cell-code .cm-content");
  await captionCode.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type('cat("Caption repeated twice")');
  captionExpected = captionExpected.replace('cat("Caption repeated")', 'cat("Caption repeated twice")');
  assert.equal(await page.evaluate(() => window.currentText()), captionExpected, "cell typing after caption editing preserves caption and options");

  const listingSource = 'Before stays.\n\n```{#lst-repeat .python lst-cap="Caption repeated"}\n# Caption repeated\nprint(x)\n```\n\nAfter stays.\n';
  await page.evaluate(text => window.mountCustomPaper("quarto", text, "default", { visual: true }), listingSource);
  const listingCaption = page.locator(".pm-raw-caption p");
  await listingCaption.waitFor();
  assert.equal(await listingCaption.innerText(), "Caption repeated");
  await listingCaption.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Space");
  await page.keyboard.type("edited");
  const listingExpected = listingSource.replace('lst-cap="Caption repeated"', 'lst-cap="Caption repeated edited"');
  assert.equal(await page.evaluate(() => window.currentText()), listingExpected, "listing caption edits leave the repeated code text intact");

  const multiCaptionSource = 'Before stays.\n\n```{r}\n#| fig-cap: "Panel set"\n#| fig-subcap: ["Left panel", "Right panel"]\nplot(1)\n```\n\nAfter stays.\n';
  await page.evaluate(text => window.mountCustomPaper("quarto", text, "default", { visual: true }), multiCaptionSource);
  const multiCaptionCell = page.locator(".pm-quarto-cell-frame");
  const visibleCaptions = multiCaptionCell.locator(".pm-quarto-cell-caption p");
  await visibleCaptions.first().waitFor();
  assert.deepEqual(await visibleCaptions.allTextContents(), ["Panel set", "Left panel", "Right panel"], "all safe caption values render as editable prose");
  await visibleCaptions.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" revised");
  let multiExpected = multiCaptionSource.replace('"Left panel"', '"Left panel revised"');
  assert.equal(await page.evaluate(() => window.currentText()), multiExpected, "first subcaption edit targets its exact option value");
  await visibleCaptions.nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" revised");
  multiExpected = multiExpected.replace('"Right panel"', '"Right panel revised"');
  assert.equal(await page.evaluate(() => window.currentText()), multiExpected, "a second caption edit uses refreshed native ranges");
}
