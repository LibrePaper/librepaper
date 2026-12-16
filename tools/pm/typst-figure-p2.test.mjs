import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, needle, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText && node.text.includes(needle)) {
      const at = node.text.indexOf(needle);
      range = { from: pos + at, to: pos + at + needle.length };
    }
  });
  assert.ok(range, `expected editable text ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("custom-kind figure caption edits preserve its drawing, kind, supplement and label", () => {
  const source = `#figure(
  circle(radius: 10pt),
  caption: [A curious atom.],
  kind: "atom",
  supplement: [Atom],
) <atom>`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(doc.child(0).type.name, "figure");
  assert.equal(doc.child(0).attrs.raw, source);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(editText(source, "A curious atom.", "A curious particle."), source.replace("A curious atom.", "A curious particle."));
});

test("parent-scope figure caption edits preserve placement, percentage width, and following content", () => {
  const source = `#set page(height: 250pt, columns: 2)

#figure(
  placement: bottom,
  scope: "parent",
  caption: [A figure across both columns.],
  rect(width: 60%),
)
#lorem(60)`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.ok(Array.from({ length: doc.childCount }, (_, index) => doc.child(index)).some(node => node.type.name === "figure"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(editText(source, "A figure across both columns.", "A wide figure."), source.replace("A figure across both columns.", "A wide figure."));
  assert.ok(source.includes("#lorem(60)"));
});

test("figure caption edits leave a kind-specific counter update and adjacent table cells intact", () => {
  const source = `#figure(
  table(columns: 2)[n][1],
  caption: [The first table.],
)
#counter(figure.where(kind: table)).update(41)
#figure(
  table(columns: 2)[n][42],
  caption: [The 42nd table.],
)`;
  const updated = editText(source, "The first table.", "The initial table.");
  assert.equal(updated, source.replace("The first table.", "The initial table."));
  assert.ok(updated.includes("#counter(figure.where(kind: table)).update(41)"));
  assert.ok(updated.includes("table(columns: 2)[n][42]"));
});

test("figure supplement and link styling remain hidden while their prose stays editable", () => {
  const source = `#set figure(supplement: [Exhibit])

#figure(
  rect(width: 3cm, height: 2cm),
  caption: [A box.],
) <box>

See @box.

#show link: underline

#link("https://example.com")[See example.com]`;
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  let visible = "";
  doc.descendants(node => { if (node.isText) visible += node.text; });
  assert.ok(visible.includes("A box."));
  assert.equal(editText(source, "A box.", "A square."), source.replace("A box.", "A square."));
  assert.ok(visible.includes("See example.com"));
  assert.ok(!visible.includes("Exhibit"));
  assert.ok(!visible.includes("#show link: underline"));
  assert.equal(editText(source, "See example.com", "Read the example"), source.replace("See example.com", "Read the example"));
});
