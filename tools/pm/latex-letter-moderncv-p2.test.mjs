import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function replaceText(doc, before, after) {
  let from, marks = [];
  doc.descendants((node, pos) => {
    if (from != null || !node.isText) return;
    const offset = node.text.indexOf(before);
    if (offset >= 0) { from = pos + offset; marks = node.marks; }
  });
  assert.ok(Number.isInteger(from), `expected editable text ${before}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + before.length, schema.text(after, marks));
  return tr.doc;
}

test("letter cc and enclosure fields remain editable in their native commands", () => {
  const source = String.raw`\begin{letter}{Ms.~Jo Lee \\ Example University}
\opening{Dear Ms.~Lee,}
Please find my application enclosed.
\closing{Best regards,}
\encl{CV}
\cc{Dean Office}
\end{letter}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const visible = new Set();
  doc.descendants(node => { if (node.isText) visible.add(node.text); });
  for (const text of ["Ms.", "Jo Lee ", "Example University", "Dear Ms.", "Lee,", "Please find my application enclosed.", "Best regards,", "CV", "Dean Office"])
    assert.ok(visible.has(text), `${text} is visible and editable`);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(serialize(replaceText(doc, "Dean Office", "Records Office").toJSON(), "latex"),
    source.replace("Dean Office", "Records Office"));
  assert.equal(serialize(replaceText(doc, "CV", "Resume").toJSON(), "latex"), source.replace("CV", "Resume"));
});

test("moderncv commented fields and list items retain their argument spelling", () => {
  const source = String.raw`\section{Skills}
\cvitemwithcomment{Software}{R, Python}{advanced}

\section{Publications}
\cvlistitem{Bayesian models for tide gauges}
\cvlistitem{Survey weights in field trials}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const visible = new Set();
  doc.descendants(node => { if (node.isText) visible.add(node.text); });
  for (const text of ["Skills", "Software", "R, Python", "advanced", "Publications", "Bayesian models for tide gauges", "Survey weights in field trials"])
    assert.ok(visible.has(text), `${text} is editable text`);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(serialize(replaceText(doc, "advanced", "expert").toJSON(), "latex"), source.replace("advanced", "expert"));
  assert.equal(serialize(replaceText(doc, "Bayesian models", "Bayesian tide-gauge models").toJSON(), "latex"),
    source.replace("Bayesian models", "Bayesian tide-gauge models"));
});
