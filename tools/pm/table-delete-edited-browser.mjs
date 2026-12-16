import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const readTemplate = path => readFileSync(new URL(path, import.meta.url), "utf8");
const cases = [
  { format: "latex", path: "../../web/src/templates/article/latex/main.tex", match: "Difference in means" },
  { format: "markdown", path: "../../web/src/templates/article/markdown/main.md", match: "Sample size" },
  { format: "typst", path: "../../web/src/templates/article/typst/main.typ", match: "Difference in means" },
  { format: "quarto", source: "---\ntitle: Table deletion\n---\n\n| Name | Value |\n| --- | ---: |\n| Alpha | 1 |\n", match: "Alpha" },
];

export async function runCases(page) {
  for (const spec of cases) {
    const source = spec.source ?? readTemplate(spec.path);
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format: spec.format, source });
    const table = page.locator(".ProseMirror table").filter({ hasText: spec.match }).first();
    await table.waitFor({ state: "visible" });
    const lastCell = table.locator("td").last();
    await lastCell.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" real test");
    const edited = await page.evaluate(() => window.currentText());
    assert.notEqual(edited, source, `${spec.format}: typing changes table source`);
    assert.match(edited, /real test/, `${spec.format}: edit appears in native source`);

    await table.locator("xpath=ancestor::*[contains(@class, 'pm-table-frame') or contains(@class, 'pm-container') and @data-env][1]").locator(".pm-frame-action").first().click();
    await page.locator("dialog.pm-frame-source-editor").waitFor();
    await page.locator("[data-pm-delete-block]").click();
    await page.waitForFunction(() => !document.querySelector(".ProseMirror table"));
    assert.equal(await page.locator(".pm-app-recovery").count(), 0, `${spec.format}: deleting edited table does not enter recovery`);
    assert.ok(!(await page.evaluate(() => window.currentText())).includes("real test"), spec.format + ": source table removed");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await table.waitFor({state: "visible"});
    assert.equal(await page.evaluate(() => window.currentText()), edited, `${spec.format}: undo restores edited table source`);
  }
}
