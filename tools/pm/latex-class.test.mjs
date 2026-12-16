import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const letter = String.raw`\documentclass{letter}
\begin{document}

Before stays.

\begin{letter}{Ms.~Jo Lee \\ Example University}
\opening{Dear Ms.~Lee,}
Thank you for your reply.
\closing{Best regards,}
\end{letter}

After stays.

\end{document}
`;
const moderncv = String.raw`\documentclass{moderncv}
\moderncvstyle{classic}
\moderncvcolor{blue}
\name{Alex}{Morgan}
\begin{document}

Before stays.

\section{Experience}
\cventry{2019--2024}{Postdoctoral fellow}{Harbor Institute}{Lisbon}{}{Modelled coastal erosion.}

After stays.

\end{document}
`;

function editText(source, needle, replacement, format = "latex") {
  const doc = schema.nodeFromJSON(parse(source, format));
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
    before, after, source, format,
    map: createPositionMap(doc, source, format),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("letter opening and closing text stays editable while recipient and wrappers remain visible", () => {
  const doc = schema.nodeFromJSON(parse(letter, "latex"));
  const letterNode = [];
  doc.descendants(node => { if (node.type.name === "container" && node.attrs.environment === "letter") letterNode.push(node); });
  assert.equal(letterNode.length, 1);
  assert.ok(letterNode[0].child(0).textContent.includes("Jo Lee"));
  assert.ok(letterNode[0].textContent.includes("Dear Ms."));
  assert.ok(letterNode[0].textContent.includes("Best regards,"));
  assert.equal(serialize(doc.toJSON(), "latex"), letter);
  assert.equal(editText(letter, "Dear Ms.", "Dear Dr."), letter.replace("Dear Ms.", "Dear Dr."));
  assert.equal(editText(letter, "Best regards,", "Kind regards,"), letter.replace("Best regards,", "Kind regards,"));
});

test("moderncv section headings are editable while cventry fields stay protected", () => {
  const doc = schema.nodeFromJSON(parse(moderncv, "latex"));
  let experienceHeading = null, cventry = null;
  doc.descendants(node => {
    if (node.type.name === "heading" && node.attrs.command === "section") experienceHeading = node;
    if (node.type.name === "container" && node.attrs.environment === "cventry") cventry = node;
  });
  assert.ok(experienceHeading);
  assert.equal(experienceHeading.textContent, "Experience");
  assert.equal(cventry.textContent, "Modelled coastal erosion.");
  assert.equal(cventry.attrs.title, "2019–2024 · Postdoctoral fellow · Harbor Institute · Lisbon");
  assert.equal(editText(moderncv, "erosion", "mapping"), moderncv.replace("erosion", "mapping"));
  assert.equal(serialize(doc.toJSON(), "latex"), moderncv);
  assert.equal(editText(moderncv, "Experience", "Selected work"), moderncv.replace("Experience", "Selected work"));
});
