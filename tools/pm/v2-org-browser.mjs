import assert from "node:assert/strict";

const title = "Learn LibrePaper with Org";
const tableSource = [
  "| Format   | Main file       |",
  "|----------+-----------------|",
  "| Markdown | =librepaper.md= |",
  "| Org      | =librepaper.org= |",
].join("\n");
const source = `#+TITLE: ${title}
#+AUTHOR: LibrePaper
#+bibliography: references.bib

Welcome to LibrePaper.

${tableSource}

* Source and preview

This file is Org.
`;

const previewTable = `<table>
  <thead><tr><td>Format</td><td>Main file</td></tr></thead>
  <tbody>
    <tr><td>Markdown</td><td><code>librepaper.md</code></td></tr>
    <tr><td>Org</td><td><code>librepaper.org</code></td></tr>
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

/** The app's visual fallback displays Org objects and edits their native source. */
export async function checkV2Org(page) {
  const url = page.url();
  await page.evaluate(() => history.replaceState(null, "", "?visual=v2"));
  await page.evaluate(text => window.mountCustomPaper("org", text), source);
  const paper = page.locator(".pm-paper .ProseMirror:not(.pmv2-content)");
  await paper.getByText("Welcome to LibrePaper.", { exact: true }).click();

  const heading = paper.locator('[data-org-preview="title"] h1');
  await heading.waitFor({ state: "visible" });
  assert.equal((await heading.innerText()).trim(), title);
  assert.doesNotMatch(await paper.innerText(), /#\+TITLE:/i);

  const table = paper.getByRole("table");
  await table.getByRole("cell", { name: "Org", exact: true }).waitFor({ state: "visible" });
  await table.getByRole("cell", { name: "librepaper.org", exact: true }).waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source);

  await page.mouse.move(0, 0);
  await checkTableStyles(page, table);

  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.waitForFunction(expected => window.currentText() === expected, source.replace(title, title + "!"));
  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
  await page.evaluate(url => history.replaceState(null, "", url), url);
}
