import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { checkTutorialTaskEnter, readTaskTutorial, tutorialTaskBox } from "./v2-task-browser.mjs";

const title = "Learn LibrePaper with Org";
const iconPath = "librepaper-icon.png";
const caption = "The LibrePaper icon, loaded as a relative project asset.";
const figureSource = [
  "#+NAME: fig:icon",
  `#+CAPTION: ${caption}`,
  "#+ATTR_HTML: :width 24%",
  "#+ATTR_LATEX: :width 0.22\\linewidth",
  `[[file:${iconPath}]]`,
].join("\n");
const proseSource = "Open =librepaper.md=, or type ~@~ to cite.";
const sourceCode = "mean(c(1,2))";
const sourceBlock = `#+BEGIN_SRC R
${sourceCode}
#+END_SRC`;
const tableSource = [
  "| Format   | Main file       |",
  "|----------+-----------------|",
  "| Markdown | =librepaper.md= |",
  "| Org      | Open =librepaper.org= or type ~help~. |",
].join("\n");
const source = `#+TITLE: ${title}
#+AUTHOR: LibrePaper
#+bibliography: references.bib

${figureSource}

Welcome to LibrePaper.

${proseSource}

${tableSource}

* Source and preview

This file is Org.

${sourceBlock}
`;

const previewTable = `<table>
  <thead><tr><td>Format</td><td>Main file</td></tr></thead>
  <tbody>
    <tr><td>Markdown</td><td><code>librepaper.md</code></td></tr>
    <tr><td>Org</td><td>Open <code>librepaper.org</code> or type <code>help</code>.</td></tr>
  </tbody>
</table>`;

async function checkTableStyles(page, table) {
  const css = await page.evaluate(() => window.houseCss);
  const width = await page.locator(".pm-paper").evaluate(paper => paper.clientWidth);
  await page.evaluate(({ css, width, previewTable }) => {
    // Resolve the editor surface the same way Preview.svelte does.
    const surface = document.createElement("div");
    surface.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;background-color:var(--color-shell);color:var(--color-text)";
    document.body.append(surface);
    const { backgroundColor: paper, color: ink } = getComputedStyle(surface);
    surface.remove();

    const frame = document.createElement("iframe");
    frame.dataset.orgStyleProbe = "true";
    frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:700px;border:0`;
    frame.srcdoc = `<!doctype html><html style="--lp-paper:${paper};--lp-ink:${ink}"><head><style>${css}</style></head><body>${previewTable}</body></html>`;
    document.body.append(frame);
  }, { css, width, previewTable });

  const frame = 'iframe[data-org-style-probe="true"]';
  const probe = page.frameLocator(frame).locator("table");
  const type = ["font-family", "font-size", "font-weight", "line-height", "color"];
  const boxes = ["background-color", "padding-top", "padding-right", "padding-bottom", "padding-left"];
  const borders = ["top", "right", "bottom", "left"].flatMap(side =>
    ["width", "style", "color"].map(property => `border-${side}-${property}`));
  const pairs = [
    ["table", table, probe, [...type, ...borders, "border-collapse", "font-variant-numeric"]],
    ["th", table.locator("th").last(), probe.locator("thead td").last(), [...type, ...boxes, ...borders, "text-align", "vertical-align"]],
    ["td", table.locator("td").last(), probe.locator("td").last(), [...type, ...boxes, ...borders, "text-align", "vertical-align"]],
    ["td code", table.locator("td code").last(), probe.locator("td code").last(), [...type, ...boxes, "border-radius"]],
  ];
  const read = (locator, properties) => locator.evaluate((element, properties) => {
    const style = getComputedStyle(element);
    return properties.map(property => {
      const border = /^(border-(?:top|right|bottom|left))-color$/.exec(property);
      if (border && style.getPropertyValue(`${border[1]}-width`) === "0px") return "";
      return style.getPropertyValue(property);
    });
  }, properties);
  try {
    const failures = [];
    for (const [label, actual, expected, properties] of pairs) {
      const [editorValues, previewValues] = await Promise.all([read(actual, properties), read(expected, properties)]);
      for (const [index, property] of properties.entries()) {
        if (editorValues[index] !== previewValues[index]) {
          failures.push(`${label} ${property}: editor ${editorValues[index]}, preview ${previewValues[index]}`);
        }
      }
    }
    assert.equal(failures.length, 0, `Org table styles differ from the preview:\n${failures.join("\n")}`);
  } finally {
    await page.locator(frame).evaluate(element => element.remove());
  }
}

async function undoChange(page, expected) {
  await page.waitForFunction(value => window.currentText() === value, expected);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(value => window.currentText() === value, source);
}

async function typeAndUndo(page, needle, offset, inserted = "X") {
  assert.equal(await page.evaluate(({ needle, offset }) => window.caretAt(needle, offset), { needle, offset }), true);
  await page.keyboard.type(inserted);
  const edited = needle.slice(0, offset) + inserted + needle.slice(offset);
  await undoChange(page, source.replace(needle, edited));
}

async function openSource(page, target) {
  await target.click();
  const dialog = page.locator(".pmv2-source-overlay[open]");
  await dialog.waitFor({ state: "visible" });
  return dialog;
}

async function editSourceAndUndo(page, target, original, replacement) {
  const dialog = await openSource(page, target);
  const input = dialog.locator("textarea");
  const actual = await input.inputValue();
  assert.ok(actual === original || actual === original + "\n", "overlay shows the exact native slice");
  await input.fill(actual.replace(original, replacement));
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await undoChange(page, source.replace(original, replacement));
}

/** Org objects, direct editing, source overlays, and project assets in V2. */
export async function checkV2Org(page) {
  const url = page.url();
  try {
    const icon = await readFile(new URL("../../docs/examples/tutorial-org/librepaper-icon.png", import.meta.url));
    const digest = createHash("sha256").update(icon).digest("hex");
    const iconUrl = `data:image/png;base64,${icon.toString("base64")}`;
    await page.evaluate(({ source, iconPath, digest, iconUrl }) => window.mountCustomPaper("org", source, "default", {
      assetFixture: { [iconPath]: digest },
      imageUrl: async path => path === iconPath ? iconUrl : null,
    }), { source, iconPath, digest, iconUrl });

    const paper = page.locator(".pm-paper .pmv2-content");
    await paper.getByText("Welcome to LibrePaper.", { exact: true }).waitFor({ state: "visible" });

    const heading = paper.locator("h1.pmv2-document-title");
    await heading.waitFor({ state: "visible" });
    assert.equal((await heading.innerText()).trim(), title);
    const titleBlock = paper.locator(".pmv2-title-block");
    assert.equal((await titleBlock.locator(".pmv2-document-author").innerText()).trim(), "LibrePaper");
    const preamble = titleBlock.locator("pre.pmv2-source-pill");
    assert.deepEqual(await preamble.allTextContents(), ["Preamble"]);
    assert.doesNotMatch(await paper.innerText(), /#\+(?:TITLE|AUTHOR|bibliography):/i);
    const preambleDialog = await openSource(page, preamble);
    assert.equal((await preambleDialog.locator("textarea").inputValue()).trimEnd(), "#+bibliography: references.bib");
    await preambleDialog.locator('[data-pmv2-object="cancel"]').click();

    const table = paper.getByRole("table");
    await table.getByRole("cell", { name: "Org", exact: true }).waitFor({ state: "visible" });
    const mixed = table.locator("td").filter({ hasText: /^Open librepaper\.org or type help\.$/ });
    await mixed.waitFor({ state: "visible" });
    assert.deepEqual(await mixed.locator("code").allTextContents(), ["librepaper.org", "help"]);
    const codeBlock = paper.locator("pre.pmv2-code-block");
    await codeBlock.waitFor({ state: "visible" });
    assert.equal(await codeBlock.locator("code").textContent(), sourceCode);
    assert.equal(await page.evaluate(() => window.currentText()), source);

    await page.mouse.move(0, 0);
    await checkTableStyles(page, table);
    await typeAndUndo(page, title, 5);

    const figure = paper.locator("figure.pmv2-figure");
    await figure.waitFor({ state: "visible" });
    await page.waitForFunction(expected => {
      const image = document.querySelector(".pmv2-content .pmv2-figure > img");
      return image?.getAttribute("src") === expected && image.complete && image.naturalWidth > 0;
    }, iconUrl);
    assert.equal(await figure.locator("img").evaluate(image => image.style.width), "24%");
    assert.equal(await figure.locator("figcaption").innerText(), caption);
    await typeAndUndo(page, caption, 3);
    const figureDialog = await openSource(page, figure.locator("button.pmv2-figure-source"));
    const figureRaw = await figureDialog.locator("textarea").inputValue();
    assert.ok(figureRaw === figureSource || figureRaw === figureSource + "\n", "figure source retains its directives");
    await figureDialog.locator('[data-pmv2-object="cancel"]').click();

    const prose = paper.locator("p").filter({ hasText: "to cite." });
    assert.deepEqual(await prose.locator("code").allTextContents(), ["librepaper.md", "@"]);
    assert.equal(await prose.innerText(), "Open librepaper.md, or type @ to cite.");
    const inlineCode = prose.locator("code").first();
    const clickAt = await inlineCode.evaluate(element => {
      const caret = document.createRange();
      caret.setStart(element.firstChild, 3);
      caret.collapse(true);
      const rectangle = caret.getBoundingClientRect();
      return { x: rectangle.left, y: rectangle.top + rectangle.height / 2 };
    });
    await page.mouse.click(clickAt.x, clickAt.y);
    const sourceOverlay = page.locator(".pmv2-source-overlay[open]");
    assert.equal(await sourceOverlay.isVisible(), false);
    await page.keyboard.press("Space");
    await inlineCode.filter({ hasText: "lib repaper.md" }).waitFor({ state: "visible" });
    await undoChange(page, source.replace("=librepaper.md=", "=lib repaper.md="));
    assert.equal(await inlineCode.textContent(), "librepaper.md");
    await typeAndUndo(page, "@", 0);

    await typeAndUndo(page, "Markdown", 4);
    await typeAndUndo(page, "librepaper.org", 3);
    await typeAndUndo(page, "help", 2, " ");
    const tableDialog = await openSource(page, paper.locator(".pmv2-sourced").filter({ has: page.getByRole("table") }).locator(":scope > button.pmv2-figure-source"));
    const tableRaw = await tableDialog.locator("textarea").inputValue();
    assert.ok(tableRaw === tableSource || tableRaw === tableSource + "\n", "table source retains its separator and native cells");
    await tableDialog.locator('[data-pmv2-object="cancel"]').click();

    await editSourceAndUndo(page, codeBlock, sourceBlock, sourceBlock.replace(sourceCode, "sum(c(1,2))"));

    await page.evaluate(({ source, iconUrl }) => window.mountCustomPaper("org", source, "default", {
      imageUrl: async () => iconUrl,
    }), { source, iconUrl });
    await figure.locator(".pmv2-figure-missing").waitFor({ state: "visible" });
    assert.equal(await figure.locator("img").getAttribute("src"), null);

    const titleOnly = "#+TITLE: Title without a preamble\n\nBody paragraph.";
    await page.evaluate(source => window.mountCustomPaper("org", source), titleOnly);
    await heading.filter({ hasText: "Title without a preamble" }).waitFor({ state: "visible" });
    assert.equal(await preamble.count(), 0, "title-only Org metadata has no preamble pill");
    assert.equal(await page.evaluate(() => window.currentText()), titleOnly);

    const tutorial = await readTaskTutorial("org", "org");
    await page.evaluate(source => window.mountCustomPaper("org", source), tutorial);
    const { box, withState } = await tutorialTaskBox(paper, tutorial, "org");
    const tutorialIs = expected => page.waitForFunction(value => window.currentText() === value, expected);
    const undoTutorial = async () => {
      await paper.focus();
      await page.keyboard.press("Control+z");
      await tutorialIs(tutorial);
    };
    await box.click();
    await tutorialIs(withState("X"));
    await undoTutorial();
    await box.focus();
    await page.keyboard.press("Space");
    await tutorialIs(withState("X"));
    await undoTutorial();
    await checkTutorialTaskEnter(page, paper, tutorial, "org", {
      placeCaret: needle => page.evaluate(needle => window.caretAt(needle, needle.length), needle),
      readSource: () => page.evaluate(() => window.currentText()),
      modifier: "Control",
    });
  } finally {
    await page.evaluate(url => history.replaceState(null, "", url), url);
  }
}
