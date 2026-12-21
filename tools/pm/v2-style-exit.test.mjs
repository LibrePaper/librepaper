import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { planStyleExit } from "../../web/tests/fixtures/legacy-visual/clipboard.js";
const wrappers = {
  latex: [["\\textbf{", "}"], ["\\emph{", "}"]],
  typst: [["*", "*"], ["_", "_"]],
  markdown: [["**", "**"], ["*", "*"]],
  quarto: [["**", "**"], ["*", "*"]],
};
for (const [format, styles] of Object.entries(wrappers)) for (const [open, close] of styles) {
  for (const tail of ["", " after."]) test(`${format} ${open}: leave style with space then ordinary typing, tail ${JSON.stringify(tail)}`, () => {
    const source = `Before ${open}Bold${close}${tail}`, snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text === "Bold");
    assert.ok(field);
    const plan = planStyleExit(snapshot, field, " ");
    assert.ok(plan);
    const at = source.indexOf(close, field.to) + close.length;
    assert.deepEqual(plan.changes, [{ from: at, to: at, expected: "", insert: " " }]);
    assert.equal(plan.source, source.slice(0, at) + " " + source.slice(at));
    assert.equal(plan.caret, at + 1);
    const fresh = parseDocument(plan.source, format), plain = fresh.fields.find(item => item.from <= plan.caret && item.to >= plan.caret && !item.marks.length);
    assert.ok(plain);
    const local = plan.caret - plain.from, next = planEdit(fresh, { kind: "replace", id: plain.id, from: local, to: local, text: "ordinary" });
    assert.ok(next);
    assert.equal(next.source, plan.source.slice(0, plan.caret) + "ordinary" + plan.source.slice(plan.caret));
    const again = parseDocument(next.source, format);
    assert.deepEqual(again.fields.find(item => item.text === "Bold").marks, field.marks);
    assert.ok(again.fields.some(item => item.text.includes("ordinary") && !item.marks.length));
    assert.equal(planStyleExit(snapshot, { ...field }, " "), null, "reject unowned field");
    for (const text of ["", "\n", "\r\n"]) assert.equal(planStyleExit(snapshot, field, text), null);
  });
}
test("nested and partial style ownership and protected scalar contexts refuse", () => {
  for (const [format, source] of [["markdown", "**Outer _Inner_ tail**"], ["typst", "#strong[*Inner*]"], ["latex", "\\textbf{Outer \\emph{Inner}}"], ["quarto", '---\ntitle: "**Bold**"\n---']]) {
    const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text === "Inner" || item.text === "Bold");
    assert.ok(field);
    assert.equal(planStyleExit(snapshot, field, " "), null);
  }
});
test("Markdown punctuation is escaped outside the intact style", () => {
  const snapshot = parseDocument("Before **Bold** after.", "markdown"), field = snapshot.fields.find(item => item.text === "Bold");
  const plan = planStyleExit(snapshot, field, "*");
  assert.ok(plan);
  assert.equal(plan.source, String.raw`Before **Bold**\* after.`);
});

for (const [format, styled, last, earlier] of [
  ["latex", String.raw`\textbf{5\% larger}`, " larger", "5"],
  ["latex", String.raw`\textbf{5\%}`, String.raw`\%`, "5"],
  ["latex", String.raw`\emph{5\% larger}`, " larger", "5"],
  ["typst", String.raw`*Five \**`, String.raw`\*`, "Five "],
  ["typst", String.raw`_Five \*_`, String.raw`\*`, "Five "],
  ["markdown", String.raw`**Five \***`, String.raw`\*`, "Five "],
  ["quarto", String.raw`**Five \***`, String.raw`\*`, "Five "],
]) test(`${format}: exit complete styled owner after escaped content ${styled}`, () => {
  const source = `Before ${styled}`, snapshot = parseDocument(source, format);
  const final = snapshot.fields.find(field => field.text === last && field.marks.length);
  assert.ok(final, `final native run ${last}`);
  const plan = planStyleExit(snapshot, final, " ");
  assert.ok(plan, "last run may exit a complete literal wrapper with earlier decoded fields");
  assert.deepEqual(plan.changes, [{ from: source.length, to: source.length, expected: "", insert: " " }]);
  assert.equal(plan.source, source + " ");
  assert.equal(plan.caret, source.length + 1);
  const fresh = parseDocument(plan.source, format), plain = fresh.fields.find(field => field.from <= plan.caret && field.to >= plan.caret && !field.marks.length);
  assert.ok(plain);
  const offset = plan.caret - plain.from;
  const typed = planEdit(fresh, { kind: "replace", id: plain.id, from: offset, to: offset, text: "plain" });
  assert.ok(typed);
  assert.equal(typed.source, source + " plain");
  assert.ok(parseDocument(typed.source, format).fields.some(field => field.text.includes("plain") && !field.marks.length));
  const nonfinal = snapshot.fields.find(field => field.text === earlier && field.marks.length);
  assert.ok(nonfinal, "separate non-final literal run exists");
  assert.equal(planStyleExit(snapshot, nonfinal, " "), null, "cannot exit from inside the wrapper");
});
