import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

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

#+BEGIN_SRC R
${sourceCode}
#+END_SRC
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

async function typeAndUndo(page, needle, offset) {
  assert.equal(await page.evaluate(({ needle, offset }) => window.caretAt(needle, offset), { needle, offset }), true);
  const edited = needle.slice(0, offset) + "X" + needle.slice(offset);
  await page.keyboard.type("X");
  await page.waitForFunction(expected => window.currentText() === expected, source.replace(needle, edited));
  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
}

/** The app's visual fallback displays Org objects and edits their native source. */
export async function checkV2Org(page) {
  const url = page.url();
  await page.evaluate(() => history.replaceState(null, "", "?visual=v2"));
  const icon = await readFile(new URL("../../docs/examples/tutorial-org/librepaper-icon.png", import.meta.url));
  const digest = createHash("sha256").update(icon).digest("hex");
  const iconUrl = `data:image/png;base64,${icon.toString("base64")}`;
  await page.evaluate(({ source, iconPath, digest, iconUrl }) => window.mountCustomPaper("org", source, "default", {
    assetFixture: { [iconPath]: digest },
    imageUrl: async path => path === iconPath ? iconUrl : null,
  }), { source, iconPath, digest, iconUrl });
  const paper = page.locator(".pm-paper .ProseMirror:not(.pmv2-content)");
  await paper.getByText("Welcome to LibrePaper.", { exact: true }).click();

  const heading = paper.locator('[data-org-preview="title"] h1');
  await heading.waitFor({ state: "visible" });
  assert.equal((await heading.innerText()).trim(), title);
  assert.deepEqual(await paper.locator('[data-org-preview="title"] .pm-org-preamble').allTextContents(), ["Preamble"]);
  assert.doesNotMatch(await paper.innerText(), /#\+TITLE:/i);

  const table = paper.getByRole("table");
  await table.getByRole("cell", { name: "Org", exact: true }).waitFor({ state: "visible" });
  const mixed = table.getByRole("cell", { name: "Open librepaper.org or type help.", exact: true });
  await mixed.waitFor({ state: "visible" });
  assert.deepEqual(await mixed.locator("code").allTextContents(), ["librepaper.org", "help"]);
  const code = paper.locator('[data-org-preview="source"] pre code');
  await code.waitFor({ state: "visible" });
  assert.equal(await code.textContent(), sourceCode);
  for (const kind of ["title", "figure", "table", "source"]) {
    assert.equal(await paper.locator(`[data-org-preview="${kind}"] button.pm-org-edit`).count(), 1, kind);
  }
  assert.equal(await page.evaluate(() => window.currentText()), source);

  await page.mouse.move(0, 0);
  await checkTableStyles(page, table);

  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.waitForFunction(expected => window.currentText() === expected, source.replace(title, title + "!"));
  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
  const figure = paper.locator('[data-org-preview="figure"] figure');
  await figure.waitFor({ state: "visible" });
  await page.waitForFunction(expected => {
    const image = document.querySelector('[data-org-preview="figure"] figure > img');
    return image?.getAttribute("src") === expected && image.complete && image.naturalWidth > 0;
  }, iconUrl);
  assert.equal(await figure.locator("img").evaluate(image => image.style.width), "24%");
  assert.equal(await figure.locator("figcaption").innerText(), caption);
  await figure.locator("figcaption").click();
  await figure.waitFor({ state: "hidden" });
  await paper.getByText("#+ATTR_HTML: :width 24%", { exact: false }).waitFor({ state: "visible" });
  await typeAndUndo(page, caption, 3);

  const prose = paper.locator("p").filter({ hasText: "to cite." });
  // Move the focus entirely outside the editable surface before inspecting
  // prose so the native delimiters are not exposed at the caret.
  await paper.evaluate(element => element.blur());
  await prose.locator("code").last().waitFor({ state: "visible" });
  assert.deepEqual(await prose.locator("code").allTextContents(), ["librepaper.md", "@"]);
  assert.equal(await prose.innerText(), "Open librepaper.md, or type @ to cite.");
  await typeAndUndo(page, "=librepaper.md=", 4);
  await typeAndUndo(page, "~@~", 1);

  await mixed.click();
  await table.waitFor({ state: "hidden" });
  await typeAndUndo(page, "=librepaper.org=", 4);
  await typeAndUndo(page, "~help~", 3);

  await page.evaluate(({ source, iconUrl }) => window.mountCustomPaper("org", source, "default", {
    imageUrl: async () => iconUrl,
  }), { source, iconUrl });
  await paper.locator('[data-org-preview="figure"] span.pmv2-figure-missing').waitFor({ state: "visible" });
  assert.equal(await figure.locator("img").getAttribute("src"), null);

  await page.evaluate(url => history.replaceState(null, "", url), url);
}
