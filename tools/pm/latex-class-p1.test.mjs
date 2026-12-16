import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "latex"));
const edit = (source, needle, replacement) => {
  const doc = docFor(source);
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const at = node.text.indexOf(needle);
      if (at >= 0) range = { from: pos + at, to: pos + at + needle.length };
    }
  });
  assert.ok(range, `missing editable text ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  return planTransaction({
    before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction],
  }).source;
};

test("moderncv cvitem label and content keep both arguments editable", () => {
  const source = String.raw`\cvitem{Languages}{English, French, Portuguese}`;
  const doc = docFor(source);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(edit(source, "Languages", "Skills"), source.replace("Languages", "Skills"));
  assert.equal(edit(source, "Portuguese", "Spanish"), source.replace("Portuguese", "Spanish"));
});

test("exam questions expose parts, choices, solutions, and their prose", () => {
  const source = String.raw`\begin{questions}
\question Consider a sample of size $n$.
\begin{parts}
\part[2] Give the estimator.
\part[3] Derive its variance.
\end{parts}
\question Which test fits a count outcome?
\begin{choices}
\choice t test
\CorrectChoice Poisson regression
\choice Logistic regression
\end{choices}
\begin{solution}
The mean is $(2+4+9)/3 = 5$.
\end{solution}
\end{questions}`;
  assert.equal(serialize(docFor(source).toJSON(), "latex"), source);
  assert.equal(edit(source, "estimator", "estimate"), source.replace("estimator", "estimate"));
  assert.equal(edit(source, "Poisson", "linear"), source.replace("Poisson", "linear"));
  assert.equal(edit(source, "mean", "average"), source.replace("mean", "average"));
  const doc = docFor(source);
  let mathPos = null, math = null;
  doc.descendants((node, pos) => {
    if (node.type.name === "math_inline" && node.attrs.value === "n") { mathPos = pos; math = node; }
  });
  assert.ok(Number.isInteger(mathPos));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.setNodeMarkup(mathPos, undefined, { ...math.attrs, value: "nZq" });
  const result = planTransaction({
    before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction],
  });
  assert.equal(result.source, source.replace("$n$", "$nZq$"));
});

test("KOMA headings and document parts preserve native command spelling", () => {
  for (const [source, title] of [
    ["\\addsec{Methods}\nThe sample was drawn in two waves.", "Methods"],
    ["\\addchap{Preface}\nThis book grew out of a course.", "Preface"],
    ["\\part{Theory}\n\\section{Model}\nText of the model section.", "Theory"],
  ]) {
    const doc = docFor(source);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.equal(edit(source, title, `${title} revised`), source.replace(title, `${title} revised`));
  }
});

test("run-in headings and Tufte sidenotes keep prose directly editable", () => {
  const source = String.raw`\paragraph{Data.} We use monthly rainfall from station records.
Results were stable across the three sites.\sidenote{Robustness checks are in the appendix.}`;
  assert.equal(serialize(docFor(source).toJSON(), "latex"), source);
  assert.equal(edit(source, "Data.", "Sample."), source.replace("Data.", "Sample."));
  assert.equal(edit(source, "monthly", "annual"), source.replace("monthly", "annual"));
  assert.equal(edit(source, "Robustness", "Sensitivity"), source.replace("Robustness", "Sensitivity"));
});

test("IEEE keywords body remains editable inside its environment", () => {
  const source = String.raw`\begin{IEEEkeywords}
sampling, bias, estimation
\end{IEEEkeywords}`;
  assert.equal(serialize(docFor(source).toJSON(), "latex"), source);
  assert.equal(edit(source, "estimation", "prediction"), source.replace("estimation", "prediction"));
});
