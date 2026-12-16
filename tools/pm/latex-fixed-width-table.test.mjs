import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("fixed-width p columns stay directly editable in LaTeX tabular", () => {
  const source = String.raw`\begin{document}
\begin{tabular}{p{5.2cm}rp{3.4cm}}
Long description & 2 & Final cell \\
\end{tabular}
\end{document}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const tables = [];
  doc.descendants(node => { if (node.type.name === "table") tables.push(node); });
  assert.equal(tables.length, 1);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  let target;
  doc.descendants((node, pos) => {
    if (!target && node.isText && node.text.includes("Final cell")) target = pos + node.text.indexOf("Final cell") + "Final cell".length;
  });
  assert.ok(target);
  const changed = serialize(new Transform(doc).insert(target, schema.text(" updated")).doc.toJSON(), "latex");
  assert.equal(changed, source.replace("Final cell", "Final cell updated"));
});
