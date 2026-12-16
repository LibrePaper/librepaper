import assert from "node:assert/strict";

const source = String.raw`\documentclass{article}
\title{A Simple Study}
\begin{document}
\maketitle

\begin{abstract}
We study how a simple linear model recovers a treatment effect.
\end{abstract}

\section{Introduction}
First paragraph.
\end{document}`;

export async function runCases(page) {
  await page.evaluate(source => window.mountCustomPaper("latex", source), source);
  const title = page.locator(".pm-document-title");
  await title.waitFor();
  assert.equal(await page.locator(".pm-document-title").count(), 1, "one visual metadata title");
  assert.equal(await title.textContent(), "A Simple Study");
  const maketitle = page.locator(".pm-latex-maketitle");
  assert.equal(await maketitle.count(), 1);
  assert.equal(await maketitle.isVisible(), false, "maketitle source atom is visually hidden");
  const abstract = page.locator('.pm-container[data-env="abstract"]');
  await abstract.waitFor();
  assert.equal(await abstract.locator(".pm-env-heading").isVisible(), true, "abstract label and pencil remain visible");
  assert.equal(await abstract.locator(".pm-env-heading .pm-container-title").isVisible(), false, "duplicate title input hidden");
  assert.equal(await abstract.locator(".pm-frame-action").count(), 1, "abstract source action remains available");
  const titleBox = await title.boundingBox();
  const abstractBox = await abstract.boundingBox();
  assert.ok(titleBox && abstractBox);
  assert.ok(abstractBox.y < titleBox.y + titleBox.height + 100, "hidden maketitle contributes no standalone frame-sized gap");

  await title.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Revised");
  assert.match(await page.evaluate(() => window.currentText()), /\\title\{A Simple Study Revised\}/);
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "undo restores exact original source");

  const untitled = String.raw`\documentclass{article}
\begin{document}
\maketitle
Body.
\end{document}`;
  await page.evaluate(value => window.mountCustomPaper("latex", value), untitled);
  const raw = page.locator(".pm-raw-block").filter({ hasText: "\\maketitle" });
  await raw.waitFor();
  assert.equal(await raw.count(), 1);
  assert.equal(await raw.isVisible(), true, "maketitle remains available when no metadata title exists");
}
