import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const examSource = String.raw`\documentclass{exam}
\begin{document}

Before stays.

\begin{questions}
\question Define a p-value in one sentence.
\question Explain why a large sample reduces the standard error.
\end{questions}

After stays.

\end{document}
`;
const elsarticleSource = String.raw`\documentclass{elsarticle}
\begin{document}

Before stays.

\begin{frontmatter}
\title{Sampling Bias}
\author{Alex Morgan}
\begin{abstract}
We study bias.
\end{abstract}
\begin{keyword}
sampling \sep bias
\end{keyword}
\end{frontmatter}

After stays.

\end{document}
`;

function editText(source, needle, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + needle.length };
    }
  });
  assert.ok(range, `expected editable text ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  const after = before.apply(transaction);
  const result = planTransaction({
    before, after, source, format: "latex",
    map: createPositionMap(doc, source, "latex"),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("exam questions expose question prose and retain markers and document source", () => {
  const doc = schema.nodeFromJSON(parse(examSource, "latex"));
  let questions = null;
  doc.descendants(node => { if (node.type.name === "container" && node.attrs.environment === "questions") questions = node; });
  assert.ok(questions);
  assert.equal(questions.childCount, 2);
  assert.match(questions.textContent, /Define a p-value/);
  assert.match(questions.textContent, /standard error/);
  assert.doesNotMatch(questions.textContent, /\\question/);
  assert.equal(serialize(doc.toJSON(), "latex"), examSource);
  assert.equal(editText(examSource, "Define", "Describe"), examSource.replace("Define", "Describe"));
  assert.equal(editText(examSource, "standard error", "sampling variability"), examSource.replace("standard error", "sampling variability"));
});

test("Elsevier frontmatter exposes title, author, abstract and keywords", () => {
  const doc = schema.nodeFromJSON(parse(elsarticleSource, "latex"));
  let frontmatter = null, abstract = null, title = null;
  doc.descendants(node => {
    if (node.type.name === "container" && node.attrs.environment === "frontmatter") frontmatter = node;
    if (node.type.name === "container" && node.attrs.environment === "abstract") abstract = node;
    if (node.type.name === "paragraph" && node.textContent === "Sampling Bias") title = node;
  });
  assert.ok(frontmatter);
  assert.ok(title);
  assert.ok(abstract);
  assert.match(abstract.textContent, /We study bias/);
  assert.match(frontmatter.textContent, /Alex Morgan/);
  assert.match(frontmatter.textContent, /sampling/);
  assert.match(frontmatter.textContent, /bias/);
  assert.equal(serialize(doc.toJSON(), "latex"), elsarticleSource);
  assert.equal(editText(elsarticleSource, "Sampling", "Selection"), elsarticleSource.replace("Sampling", "Selection"));
  assert.equal(editText(elsarticleSource, "study", "estimate"), elsarticleSource.replace("study", "estimate"));
  assert.equal(editText(elsarticleSource, "Alex Morgan", "Alex Rivera"), elsarticleSource.replace("Alex Morgan", "Alex Rivera"));
  assert.equal(editText(elsarticleSource, "sampling", "rainfall"), elsarticleSource.replace("sampling", "rainfall"));
});
