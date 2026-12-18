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

  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.waitForFunction(expected => window.currentText() === expected, source.replace(title, title + "!"));
  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
  await page.evaluate(url => history.replaceState(null, "", url), url);
}
