import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const nestedSource = String.raw`\documentclass{article}
\begin{document}
\begin{enumerate}
\item First outer item.
\begin{itemize}
\item Inner literalword stays editable.
\item Another inner item.
\end{itemize}
\item Second outer item.
\end{enumerate}
\end{document}`;

function visit(node, callback) {
  callback(node);
  for (const child of node.content || []) visit(child, callback);
}

function findText(doc, needle) {
  let result = null;
  doc.descendants((node, pos) => {
    if (!result && node.isText && node.text.includes(needle)) result = {node, pos: pos + node.text.indexOf(needle)};
  });
  assert.ok(result, `missing ${needle}`);
  return result;
}

function verifyListMapping(source) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const map = createPositionMap(doc, source, "latex");
  const listWords = new Set();
  const mapped = new Set();
  doc.descendants((node, pos) => {
    if (node.type.name === "ordered_list" || node.type.name === "bullet_list") {
      node.descendants((child, childPos) => {
        if (!child.isText) return;
        for (const match of child.text.matchAll(/[\p{L}\p{N}]{3,}/gu)) {
          const visual = pos + 1 + childPos + match.index;
          const sourceAt = map.toSource(visual);
          assert.equal(source.slice(sourceAt, sourceAt + match[0].length), match[0]);
          if (map.toVisual(sourceAt) === visual) mapped.add(match[0]);
          listWords.add(match[0]);
        }
      });
    }
  });
  assert.ok(listWords.size > 0);
  assert.deepEqual(mapped, listWords, "every list word maps to its exact native bytes");
  assert.equal(serialize(doc.toJSON(), "latex"), source, "unchanged nested source round-trips byte-for-byte");
  return {doc, map};
}

test("nested itemize and enumerate parse as editable children and map each word", () => {
  const {doc} = verifyListMapping(nestedSource);
  const outer = doc.content.content.find(node => node.type.name === "ordered_list");
  assert.ok(outer);
  assert.equal(outer.childCount, 2);
  assert.equal(outer.child(0).child(1).type.name, "bullet_list");
  assert.equal(outer.child(0).child(1).childCount, 2);
});

test("editing a nested list literal plans an exact guarded source change", () => {
  const json = parse(nestedSource, "latex");
  const doc = schema.nodeFromJSON(json);
  const before = EditorState.create({schema, doc});
  const found = findText(before.doc, "literalword");
  const sourceAt = nestedSource.indexOf("literalword");
  const map = createPositionMap(doc, nestedSource, "latex");
  assert.equal(map.toSource(found.pos), sourceAt);
  assert.equal(map.toVisual(sourceAt), found.pos);
  const tr = before.tr.insertText("updatedword", found.pos, found.pos + "literalword".length);
  const after = before.apply(tr);
  const plan = planTransaction({before, after, source: nestedSource, format: "latex", map, transactions: [tr]});
  const expected = nestedSource.replace("literalword", "updatedword");
  assert.equal(plan.source, expected);
  for (const change of plan.changes) assert.equal(nestedSource.slice(change.from, change.to), change.expected);
});

test("a terminal space in a LaTeX item stays mapped for the next typed character", () => {
  const source = String.raw`\documentclass{article}
\begin{document}
\begin{itemize}
\item Units${" "}
\end{itemize}
\end{document}`;
  const parsed = parse(source, "latex");
  // Planner mode exposes the horizontal part of paragraph trailing whitespace.
  const paragraph = parsed.content[0].content[0].content[0];
  assert.equal(paragraph.attrs.trailing, " ");
  paragraph.content[0].text += paragraph.attrs.trailing;
  paragraph.attrs.trailing = "";
  const doc = schema.nodeFromJSON(parsed);
  const before = EditorState.create({schema, doc});
  const found = findText(before.doc, "Units ");
  const spacePos = found.pos + "Units".length;
  const map = createPositionMap(doc, source, "latex");
  const sourceSpace = source.indexOf("Units ") + "Units".length;
  assert.equal(map.toSource(spacePos), sourceSpace);
  assert.equal(map.toVisual(sourceSpace), spacePos);
  const tr = before.tr.insertText("h", spacePos + 1);
  const after = before.apply(tr);
  const plan = planTransaction({before, after, source, format: "latex", map, transactions: [tr]});
  assert.equal(plan.source, source.replace("Units ", "Units h"));
});

test("captured Google Docs LaTeX lists retain exact round trips and source ownership", () => {
  const source = readFileSync(new URL("../../web/tests/fixtures/paste/captured/google-docs-chrome.expected.tex", import.meta.url), "utf8");
  verifyListMapping(source);
});
