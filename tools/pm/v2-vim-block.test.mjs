import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native Vim block imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planVimBlock } = await import("../../web/src/lib/prosemirror-v2/vim-block.js");
function operate(source, format, needle, action, register) {
  const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text.includes(needle));
  assert.equal(Boolean(field), true);
  const plan = planVimBlock(snapshot, field.id, action, register);
  assert.equal(plan !== null, true);
  const change = plan.changes[0];
  assert.equal(source.slice(change.from, change.to), change.expected);
  assert.equal(source.slice(0, change.from) + change.insert + source.slice(change.to), plan.source);
  return plan;
}
for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const newline of ["\n", "\r\n"]) test(`${format}: guarded linewise register and paste preserve native inline spelling ${newline.length}`, () => {
    const bold = format === "latex" ? "\\textbf{Bold}" : format === "typst" ? "*Bold*" : "**Bold**";
    const native = `${bold} Alpha $x+1$.`, source = ["First.", native, "Last."].join(newline.repeat(2));
    const middle = operate(source, format, "Alpha", "dd");
    assert.equal(middle.register, native);
    assert.equal(middle.source, "First." + newline.repeat(2) + "Last.");
    const pasted = operate(middle.source, format, "First", "p", middle.register);
    assert.equal(pasted.source, source);
    assert.equal(pasted.caret, source.indexOf(bold));
    const first = operate(source, format, "First", "dd");
    assert.equal(first.source, native + newline.repeat(2) + "Last.");
    assert.equal(first.caret, 0);
    const last = operate(source + newline, format, "Last", "dd");
    assert.equal(last.source, "First." + newline.repeat(2) + native + newline);
    assert.equal(operate(native + newline, format, "Alpha", "dd").source, "");
  });
  test(`${format}: soft wraps, structural owners and hidden comments refuse`, () => {
    const hidden = format === "latex" ? "% hidden\n" : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    for (const source of ["Alpha\nbeta.", `Alpha ${hidden} beta.`, format === "latex" ? "\\begin{itemize}\n\\item Alpha\n\\end{itemize}" : "- Alpha"]) {
      const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text.includes("Alpha"));
      assert.equal(Boolean(field), true);
      assert.equal(planVimBlock(snapshot, field.id, "dd") === null, true);
    }
  });
}
test("latex: document body is transparent and its preamble and closers stay exact", () => {
  const source = "\\documentclass{article}\n  \\begin{document}\nFirst.\n\nMiddle $x$.\n\nLast.\n  \\end{document}\n";
  const plan = operate(source, "latex", "Middle", "dd");
  assert.equal(plan.source, source.replace("Middle $x$.\n\n", ""));
  const pasted = operate(plan.source, "latex", "First", "p", plan.register);
  assert.equal(pasted.source, source);
});
test("native register cannot introduce a block or hidden source program", () => {
  const snapshot = parseDocument("Alpha.", "markdown"), field = snapshot.fields[0];
  for (const register of ["# Heading", "- Item", "<!-- hidden -->", "One\nTwo", ""]) {
    assert.equal(planVimBlock(snapshot, field.id, "p", register) === null, true);
  }
});


for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: paste restores the sole deleted native paragraph into empty source`, () => {
  const original = "Only $x+1$ paragraph.", removed = operate(original, format, "Only", "dd");
  assert.equal(removed.source, "");
  const empty = parseDocument(removed.source, format), field = empty.fields[0];
  const pasted = planVimBlock(empty, field.id, "p", removed.register);
  assert.equal(pasted?.source, original);
  assert.equal(pasted?.caret, 0);
  assert.equal(pasted?.changes[0].expected, "");
  assert.equal(pasted?.changes[0].insert, original);
});
test("linewise operations require an actual field id and never consume extra blank paragraphs", () => {
  const source = "First.\n\n\n\nSecond.", snapshot = parseDocument(source, "markdown"), field = snapshot.fields[0];
  assert.equal(planVimBlock(snapshot, undefined, "dd") === null, true);
  assert.equal(planVimBlock(snapshot, "missing", "dd") === null, true);
  assert.equal(planVimBlock(snapshot, field.id, "dd") === null, true);
  const second = snapshot.fields.find(item => item.text === "Second.");
  assert.equal(planVimBlock(snapshot, second.id, "dd") === null, true);
});
