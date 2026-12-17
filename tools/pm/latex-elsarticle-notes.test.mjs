import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const initial = String.raw`Before stays.

\begin{frontmatter}
\title{Sampling Bias\tnoteref{t1}}
\tnotetext[t1]{Funded by a grant.}
\author[harbor]{Alex Morgan\fnref{fn1}}
\fntext[fn1]{Visiting scholar.}
\address[harbor]{Harbor Institute, Lisbon}
\end{frontmatter}

After stays.`;

test("Elsevier note references preserve title, author and address edits", () => {
  let source = initial;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement] of [["Sampling Bias", "Sampling Error"], ["Alex Morgan", "Alex Taylor"], ["Harbor Institute, Lisbon", "Harbor Institute, Porto"], ["After stays.", "After remains."]]) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.equal(typeof from, "number");
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
      map: createPositionMap(doc, source, "latex"), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, replacement));
    source = plan.source;
  }
});
