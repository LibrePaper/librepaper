import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function context(source, format) {
  const doc = schema.nodeFromJSON(parse(source, format));
  const map = createPositionMap(doc, source, format);
  let math = null;
  doc.forEach((node, pos) => { if (!math && node.type.name === "math_display") math = { node, pos }; });
  assert.ok(math, `${format}: expected a display math object`);
  return { doc, map, math, state: EditorState.create({ schema, doc }) };
}

function replaceMath(source, format, update) {
  const ctx = context(source, format);
  const attrs = { ...ctx.math.node.attrs, value: update(ctx.math.node.attrs.value) };
  const next = ctx.math.node.type.create(attrs);
  const tr = ctx.state.tr.replaceWith(ctx.math.pos, ctx.math.pos + ctx.math.node.nodeSize, next);
  return planTransaction({ before: ctx.state, after: ctx.state.apply(tr), source, format, map: ctx.map, transactions: [tr] });
}

const latex = String.raw`\begin{document}
Before.

\begin{align}
  a &= b % first step
    &= c % second step, with $ in the comment
\end{align}

After.
\end{document}`;

const typst = String.raw`Before.

$ a + b // first term
  + c /* second */ $

After.`;

test("localized LaTeX math edits map around internal comments", () => {
  const result = replaceMath(latex, "latex", value => {
    assert.ok(value.includes("a &= b"));
    return value.replace("a &= b", "a &= z");
  });
  assert.equal(result.source, latex.replace("a &= b % first step", "a &= z % first step"));
  assert.ok(result.source.includes("% first step"));
  assert.ok(result.source.includes("% second step, with $ in the comment"));
});

test("localized Typst math edits map around line and block comments", () => {
  const result = replaceMath(typst, "typst", value => {
    assert.ok(value.includes("a + b"));
    return value.replace("a + b", "a + z");
  });
  assert.equal(result.source, typst.replace("a + b // first term", "a + z // first term"));
  assert.ok(result.source.includes("// first term"));
  assert.ok(result.source.includes("/* second */"));
});

test("math edits whose minimal source diff crosses a hidden comment are rejected", () => {
  const result = replaceMath(latex, "latex", () => "x");
  assert.equal(result.reason, "transaction-crosses-hidden-comment");
  assert.equal(result.source, undefined);
});

test("deleting a commented equation preserves comments in place and neighbors", () => {
  const ctx = context(latex, "latex");
  const tr = ctx.state.tr.delete(ctx.math.pos, ctx.math.pos + ctx.math.node.nodeSize);
  const result = planTransaction({ before: ctx.state, after: ctx.state.apply(tr), source: latex, format: "latex", map: ctx.map, transactions: [tr] });
  const expected = latex.replace(/\\begin\{align\}[\s\S]*?\\end\{align\}/,
    "% first step\n% second step, with $ in the comment\n")
    .replace("% second step, with $ in the comment\n\n\nAfter.", "% second step, with $ in the comment\n\nAfter.");
  assert.equal(result.source, expected);
  assert.ok(result.source.includes("Before."));
  assert.ok(result.source.includes("After."));

  let shift = 0;
  const inverse = [...result.changes].sort((a, b) => a.from - b.from).map(change => {
    const from = change.from + shift;
    shift += change.insert.length - (change.to - change.from);
    return { from, to: from + change.insert.length, expected: change.insert, insert: change.expected };
  }).reverse();
  let restored = result.source;
  for (const change of inverse) {
    assert.equal(restored.slice(change.from, change.to), change.expected);
    restored = restored.slice(0, change.from) + change.insert + restored.slice(change.to);
  }
  assert.equal(restored, latex);
});

test("deleting commented Typst math keeps comments and one blank line before its neighbor", () => {
  const ctx = context(typst, "typst");
  const tr = ctx.state.tr.delete(ctx.math.pos, ctx.math.pos + ctx.math.node.nodeSize);
  const result = planTransaction({ before: ctx.state, after: ctx.state.apply(tr), source: typst, format: "typst", map: ctx.map, transactions: [tr] });
  const expected = typst.replace(/\$ a \+ b[\s\S]*?\+ c \/\* second \*\/ \$/,
    "// first term\n/* second */\n").replace("/* second */\n\n\nAfter.", "/* second */\n\nAfter.");
  assert.equal(result.source, expected);
  assert.ok(result.source.includes("// first term"));
  assert.ok(result.source.includes("/* second */"));
  assert.ok(result.source.includes("Before."));
  assert.ok(result.source.includes("After."));
});
