import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native Vim block imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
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
  test(`${format}: structural owners and hidden comments refuse`, () => {
    const hidden = format === "latex" ? "% hidden\n" : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    for (const source of [`Alpha ${hidden} beta.`, format === "latex" ? "\\begin{itemize}\n\\item Alpha\n\\end{itemize}" : "- Alpha"]) {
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
  for (const register of ["# Heading", "- Item", "<!-- hidden -->", "One\n\nTwo", ""]) {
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

for (const format of ["latex", "typst", "markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
  test(`${format}: plain soft-wrapped dd and p work from either source line (${newline.length})`, () => {
    const native = "Alpha" + newline + "beta.", source = ["First.", native, "Last."].join(newline.repeat(2));
    for (const word of ["Alpha", "beta"]) {
      const removed = operate(source, format, word, "dd");
      assert.equal(removed.register, native);
      assert.equal(removed.source, ["First.", "Last."].join(newline.repeat(2)));
      assert.equal(operate(removed.source, format, "First", "p", removed.register).source, source);
    }
  });
  test(`${format}: rich wrapped paragraph source is one linewise register from every source line (${newline.length})`, () => {
    const bold = format === "latex" ? "\\textbf{Bold}" : format === "typst" ? "*Bold*" : "**Bold**";
    const native = `${bold} Alpha${newline}beta $x+1$.${newline}Last source line.`, source = ["First.", native, "Last."].join(newline.repeat(2));
    for (const word of ["Alpha", "beta", "Last source"]) {
      const removed = operate(source, format, word, "dd");
      assert.equal(removed.register, native);
      assert.equal(removed.source, ["First.", "Last."].join(newline.repeat(2)));
      const pasted = operate(removed.source, format, "First", "p", removed.register);
      assert.equal(pasted.source, source);
      assert.equal(pasted.caret, source.indexOf(bold));
      const fresh = parseDocument(pasted.source, format), field = fresh.fields.find(field => field.text.startsWith("beta"));
      assert.ok(field);
      assert.equal(planEdit(fresh, { kind: "replace", id: field.id, from: 4, to: 4, text: "X" })?.source, source.replace("beta", "betaX"));
    }
    const firstSource = [native, "After."].join(newline.repeat(2)), removedFirst = operate(firstSource, format, "beta", "dd");
    assert.equal(removedFirst.source, "After.");
    assert.equal(removedFirst.caret, 0);
    const lastSource = ["Before.", native].join(newline.repeat(2));
    assert.equal(operate(lastSource, format, "beta", "dd").source, "Before.");
    assert.equal(operate(native, format, "beta", "dd").source, "");
  });
  test(`${format}: explicit hard-break seam cannot delete beta and attach Last to Alpha (${newline.length})`, () => {
    const hardBreak = format === "latex" ? "\\\\" : format === "typst" ? "\\" : "  ";
    const source = `First.${newline}${newline}Alpha${hardBreak}${newline}beta.${newline}${newline}Last.`, snapshot = parseDocument(source, format);
    for (const word of ["Alpha", "beta"]) {
      const field = snapshot.fields.find(field => field.text.includes(word));
      assert.ok(field);
      assert.equal(planVimBlock(snapshot, field.id, "dd"), null, `${word}: hard breaks are not soft source wrapping`);
    }
    assert.equal(snapshot.source, source);
  });
  test(`${format}: wrapped hidden source remains protected even with ordinary outer paragraphs (${newline.length})`, () => {
    const hidden = format === "latex" ? "% hidden" : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    const source = `First.${newline}${newline}Alpha ${hidden}${newline}beta.${newline}${newline}Last.`, snapshot = parseDocument(source, format);
    for (const word of ["Alpha", "beta"]) {
      const field = snapshot.fields.find(field => field.text.includes(word));
      assert.ok(field);
      assert.equal(planVimBlock(snapshot, field.id, "dd"), null);
    }
  });
}
