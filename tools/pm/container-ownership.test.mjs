import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const repeated = "Repeated ordinary paragraph.";
const sources = {
  latex: String.raw`\documentclass{article}
\begin{document}
Before stays.

\begin{theorem}[Outer title]\label{thm:outer}
\begin{lemma}[Inner title]\label{lem:inner}
Repeated ordinary paragraph.

Repeated ordinary paragraph.
\end{lemma}
\end{theorem}

After stays.
\end{document}
`,
  typst: `Before stays.

#quote(block: true)[
#quote(block: true)[
Repeated ordinary paragraph.

Repeated ordinary paragraph.
]
]

After stays.
`,
  markdown: `Before stays.

> > Repeated ordinary paragraph.
> >
> > Repeated ordinary paragraph.

After stays.
`,
  quarto: `Before stays.

:::: {.callout-note #outer-note}

::: {#thm-inner}

Repeated ordinary paragraph.

Repeated ordinary paragraph.

:::

::::

After stays.
`,
};

function editSecond(source, format, needle, insert, expectedOffset) {
  const doc = schema.nodeFromJSON(parse(source, format));
  assert.equal(serialize(doc.toJSON(), format), source, "original source roundtrips exactly");
  const paragraphs = [];
  doc.descendants((node, position) => {
    if (node.type.name === "paragraph" && node.textContent === repeated) paragraphs.push(position);
  });
  // After the first edit only the first repeated paragraph keeps its old text.
  const matches = [];
  doc.descendants((node, position) => {
    if (node.isText && node.text.includes(needle)) matches.push(position + node.text.indexOf(needle));
  });
  const visual = needle === "ordinary" ? matches[1] : matches[0];
  assert.equal(Number.isInteger(visual), true, "independent second paragraph is editable");
  if (needle === "ordinary") assert.equal(paragraphs.length, 2, "both identical paragraph instances are emitted");
  assert.equal(doc.resolve(visual).depth >= 3, true, "target is inside two nested containers");
  const map = createPositionMap(doc, source, format);
  for (let offset = 0; offset <= needle.length; offset++) {
    for (const assoc of [-1, 1]) {
      assert.equal(map.toSource(visual + offset, assoc), expectedOffset + offset, `native boundary ${offset}/${assoc}`);
      assert.equal(map.toVisual(expectedOffset + offset, assoc), visual + offset, `visual boundary ${offset}/${assoc}`);
      assert.equal(map.toVisualCaret(expectedOffset + offset, assoc), visual + offset, `caret boundary ${offset}/${assoc}`);
    }
  }
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(insert, visual, visual + needle.length);
  const plan = planTransaction({ before, after: before.apply(transaction), source, format, map, transactions: [transaction] });
  assert.equal(plan.reason, undefined, "planner accepts direct prose edit");
  const expected = source.slice(0, expectedOffset) + insert + source.slice(expectedOffset + needle.length);
  assert.equal(plan.source, expected, "only the second nested paragraph changes; wrappers, labels and whitespace stay exact");
  const fresh = schema.nodeFromJSON(parse(plan.source, format));
  assert.equal(serialize(fresh.toJSON(), format), expected, "edited source roundtrips after reparse");
  return expected;
}

for (const [format, fixture] of Object.entries(sources)) {
  for (const eol of ["\n", "\r\n"]) {
    test(`${format}: repeated nested paragraph ownership ${eol.length === 2 ? "CRLF" : "LF"}`, () => {
      let source = fixture.replaceAll("\n", eol);
      const second = source.indexOf(repeated, source.indexOf(repeated) + repeated.length);
      assert.equal(second >= 0, true);
      const offset = second + "Repeated ".length;
      source = editSecond(source, format, "ordinary", "revised", offset);
      source = editSecond(source, format, "revised", "updated prose", offset);
      assert.equal(source.includes(repeated), true, "first identical paragraph remains unchanged");
    });
  }
}
