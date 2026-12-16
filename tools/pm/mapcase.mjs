import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const TEXT = { one: "caf\u00e9", two: "cafe\u0301", three: "\u{1F469}\u200D\u{1F52C}", four: "\u6F22\u5B57", five: "caf\u00e9" };
const ANCHORS = Object.keys(TEXT), decoys = Object.values(TEXT).join(" "), replacement = "X\u00e9\u{1F600}";
const syntax = {
  latex: { head: "\\documentclass{article}\n\\begin{document}\n", tail: "\n\\end{document}\n", inline: t => `% ${t}\n`, standalone: t => `% ${t}` },
  typst: { head: "", tail: "", inline: t => `/* ${t} */ `, standalone: t => `// ${t}` },
  markdown: { head: "", tail: "", inline: t => `<!-- ${t} --> `, standalone: t => `<!-- ${t} -->` },
  quarto: { head: '---\ntitle: "Anchors"\n---\n\n', tail: "", inline: t => `<!-- ${t} --> `, standalone: t => `<!-- ${t} -->` },
};

// Offsets are sums of segment lengths, never indexOf or the code under test.
function layout(format) {
  const { head, tail, inline, standalone } = syntax[format];
  const parts = [
    head, "Start ", { id: "one", text: TEXT.one }, " then ", { id: "hide1", text: inline(decoys) },
    { id: "two", text: TEXT.two }, " beside ", { id: "three", text: TEXT.three }, " and ", { id: "four", text: TEXT.four },
    " close.\n\n", { id: "hide2", text: standalone(decoys) }, "\n\nAgain ", { id: "five", text: TEXT.five }, " end.\n", tail,
  ];
  let source = "";
  const at = {};
  for (const part of parts) {
    if (typeof part === "string") source += part;
    else { at[part.id] = [source.length, source.length + part.text.length]; source += part.text; }
  }
  return { source, at };
}

function setup(source, format) {
  const doc = schema.nodeFromJSON(parse(source, format));
  return { doc, map: createPositionMap(doc, source, format) };
}

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: anchors, hidden seams and planned edits map exactly`, () => {
    const { source, at } = layout(format);
    const { doc, map } = setup(source, format);
    for (const id of ANCHORS) {
      const [from, to] = at[id];
      const v1 = map.toVisual(from, 1), v2 = map.toVisual(to, -1);
      assert.ok(Number.isInteger(v1) && Number.isInteger(v2), `${format} ${id}`);
      assert.equal(doc.textBetween(v1, v2), TEXT[id], `${format} ${id}`);
      assert.equal(map.toSource(v1, 1), from, `${format} ${id}`);
      assert.equal(map.toSource(v2, -1), to, `${format} ${id}`);
    }
    assert.ok(map.toVisual(at.one[0], 1) < map.toVisual(at.five[0], 1), `${format} one before five`);
    for (const id of ["hide1", "hide2"]) {
      const [from, to] = at[id];
      const seams = new Set();
      for (let offset = from + 1; offset < to; offset++) seams.add(map.toVisual(offset, 1));
      assert.equal(seams.size, 1, `${format} ${id} seams ${[...seams]}`);
      if (id === "hide1") assert.ok(Number.isInteger([...seams][0]), `${format} hide1 seam not integer`);
    }
    assert.equal(doc.textContent.split(TEXT.one).length - 1, 2, `${format} visible cafe count`);
    assert.equal(doc.textContent.split(TEXT.three).length - 1, 1, `${format} visible ZWJ count`);
    for (const id of ANCHORS) {
      const [from, to] = at[id];
      const before = EditorState.create({ schema, doc });
      const tr = before.tr.insertText(replacement, map.toVisual(from, 1), map.toVisual(to, -1));
      const result = planTransaction({ before, after: before.apply(tr), source, format, map, transactions: [tr] });
      assert.equal(result.reason, undefined, `${format} ${id} edit`);
      assert.equal(result.source, source.slice(0, from) + replacement + source.slice(to), `${format} ${id} edit`);
      const delta = replacement.length - (to - from);
      const next = setup(result.source, format);
      for (const later of ANCHORS.slice(ANCHORS.indexOf(id) + 1)) {
        const [f, t] = at[later];
        const visual = next.doc.textBetween(next.map.toVisual(f + delta, 1), next.map.toVisual(t + delta, -1));
        assert.equal(visual, TEXT[later], `${format} ${id} edit, later ${later}`);
      }
    }
  });
}
