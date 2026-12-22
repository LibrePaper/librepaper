import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planCitation } from "../../web/src/lib/compiler-visual/source/citations.js";
import { planDisplayMath } from "../../web/src/lib/compiler-visual/source/display.js";
import { planHeading } from "../../web/src/lib/compiler-visual/source/headings.js";
import { planList } from "../../web/src/lib/compiler-visual/source/lists.js";

for (const nl of ["\n", "\r\n"]) test(`description optional labels refuse citation syntax (${nl.length})`, () => {
  const source = ["\\begin{description}", "\\item[Repeated label] Ordinary body.", "\\item[Repeated label] Another body.", "\\end{description}", "", "Following."].join(nl);
  const parsed = parseDocument(source, "latex"), labels = parsed.fields.filter(field => field.option);
  assert.equal(labels.length, 2);
  for (const field of labels) {
    const selection = { anchor: field.from + 2, head: field.from + 2 };
    assert.equal(planCitation(parsed, selection, "smith2020"), null);
    assert.equal(planDisplayMath(parsed, selection), null);
    assert.equal(planHeading(parsed, selection, 1), null);
    assert.equal(planList(parsed, selection, "bullet"), null);
  }
  const body = parsed.fields.find(field => field.text.includes("Ordinary body.")), at = body.from + 8;
  const plan = planCitation(parsed, { anchor: at, head: at }, "smith2020");
  assert.ok(plan);
  assert.equal(plan.source.slice(0, at), source.slice(0, at));
  assert.equal(plan.source.slice(at + plan.changes[0].insert.length), source.slice(at));
});
for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: native prose remains accepted across commands`, () => {
  const source = "Ordinary words.\n\nFollowing.", parsed = parseDocument(source, format), selection = { anchor: 5, head: 5 };
  assert.ok(planCitation(parsed, selection, "smith2020"));
  assert.ok(planDisplayMath(parsed, selection));
  assert.ok(planHeading(parsed, selection, 1));
  assert.ok(planList(parsed, selection, "bullet"));
});
test("display refuses every inline extent, including non-style span envelopes", () => {
  for (const source of ["**Visible**", "[Visible](https://example.test)", "[Visible]{.smallcaps}"]) {
    const parsed = parseDocument(source, "markdown"), field = parsed.fields.find(field => field.text === "Visible");
    assert.ok(field);
    assert.ok(field.extents.length, "parser owns the surrounding native envelope");
    assert.equal(planDisplayMath(parsed, { anchor: field.from + 2, head: field.from + 2 }), null);
  }
});
test("styled native prose may still become a list or heading", () => {
  const source = "Before **Visible** after.", parsed = parseDocument(source, "markdown"), selection = { anchor: 2, head: 2 };
  assert.equal(planList(parsed, selection, "bullet")?.source, "- " + source);
  assert.equal(planHeading(parsed, selection, 1)?.source, "# " + source);
});
