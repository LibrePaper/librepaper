import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const template = readFileSync(new URL("../../web/src/templates/article/typst/main.typ", import.meta.url), "utf8")
  .replaceAll("{{title}}", "Typst Repro Article")
  .replaceAll("{{author}}", "Repro Author");

/** Consecutive edits in the article starter must preserve all unrelated syntax. */
export async function checkTypstRepro(page) {
  await page.evaluate(source => window.mountCustomPaper("typst", source), template);
  await page.locator(".ProseMirror .pm-document-title").waitFor();
  let expected = template;
  for (const [needle, addition] of [
    ["Information theory", "In recent work, "],
    ["Estimated treatment effect by estimator", "The "],
    ["Typst Repro Article", "Revised "],
    [" denote the outcome", " now"],
    ["Repro Author", 'Alex "Sam" '],
    ["Repro Author", "A\\B "],
  ]) {
    assert(await page.evaluate(value => window.caretAt(value, 0), needle), needle);
    await page.keyboard.type(addition);
    expected = expected.replace(needle, addition.replace(/["\\]/g, "\\$&") + needle);
    assert.equal(await page.locator(".pm-app-recovery").count(), 0, needle);
    assert.equal(await page.evaluate(() => window.currentText()), expected, needle);
  }
  await page.evaluate(source => window.mountCustomPaper("typst", source), expected);
  const author = page.locator(".ProseMirror .pm-document-author");
  await author.waitFor();
  assert.equal(await author.textContent(), 'Alex "Sam" A\\B Repro Author');
  assert(await page.evaluate(() => window.caretAt("Sam", 0)));
  await page.keyboard.press("Backspace");
  assert.equal(await page.evaluate(() => window.currentText()), expected.replace('\\"Sam', "Sam"));
  assert.equal(await page.locator(".pm-app-recovery").count(), 0);
}
