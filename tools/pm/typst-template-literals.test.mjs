import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { typstFrontmatter } from "../../web/src/lib/prosemirror/typst-frontmatter.js";

test("index terms and bracket author names retain syntax and prior authored escapes", () => {
  let source = String.raw`#show: paper.with(
  title: [A paper],
  authors: ((name: [Alex \# One], email: "private@example.test"), (name: "Sam \"Two\"",)),
  index-terms: ("Rain \"quoted\"", "Fields"),
)

Following prose.
`;
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement, encoded = replacement] of [
    ["Alex", "Alex * //", String.raw`Alex \* \/\/`],
    ["One", "Other #", String.raw`Other \#`],
    ["Rain", 'Rain "new"', String.raw`Rain \"new\"`],
    ["Fields", "Fields \\", "Fields \\\\"],
    ["Sam", 'Sam "new"', String.raw`Sam \"new\"`],
    ["Following prose.", "Following prose revised."],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
      if (node.isText) assert.equal(node.text.includes("private@example.test"), false);
    });
    assert.equal(typeof from, "number");
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "typst",
      map: createPositionMap(doc, source, "typst"), transactions: [tr] });
    assert.equal(plan.source, source.replace(needle, encoded));
    source = plan.source;
  }
});

test("computed author names and arbitrary metadata remain protected", () => {
  const fields = typstFrontmatter('#show: paper.with(authors: ((name: [#person()], email: "private"),), index-terms: (calculate(), "Literal"), secret: "Hidden")');
  assert.equal(fields.length, 1);
  assert.equal(fields[0].value, "Literal");
});
