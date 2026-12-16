import assert from "node:assert/strict";

export async function runCases(page) {
  const source = `See @smith2020 and @jones2022.

#bibliography("refs.bib", style: "chicago-author-date")
`;
  const bib = `@article{smith2020, author = {Jane Smith}, title = {A Study of Samples}, year = {2020}, journal = {Journal of Examples}}
@article{jones2022, author = {Alex Jones}, title = {Further Results}, year = {2022}, journal = {Applied Studies}}`;
  await page.evaluate(({ source, bib }) => window.mountCustomPaper("typst", source, "default", { citationFixture: bib }), { source, bib });
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const bibliography = editor.locator('.pm-raw-rendered section[role="doc-bibliography"]');
  await bibliography.waitFor({ state: "visible", timeout: 30000 });
  const entries = bibliography.locator("ul > li");
  await page.waitForFunction(() => document.querySelectorAll('.pm-raw-rendered section[role="doc-bibliography"] ul > li').length >= 2, null, { timeout: 30000 });
  assert(await entries.count() >= 2, "both cited bibliography entries render as list items");
  assert((await bibliography.textContent()).includes("A Study of Samples"));
  assert((await bibliography.textContent()).includes("Further Results"));
  const hanging = await entries.first().evaluate(el => ({
    indent: getComputedStyle(el).textIndent,
    padding: getComputedStyle(el).paddingInlineStart,
    tag: el.tagName,
  }));
  assert.equal(hanging.tag, "LI");
  assert(parseFloat(hanging.indent) < 0, `bibliography entry has hanging indentation: ${JSON.stringify(hanging)}`);
  assert(parseFloat(hanging.padding) > 0, `bibliography entry reserves a hanging indent: ${JSON.stringify(hanging)}`);
}
