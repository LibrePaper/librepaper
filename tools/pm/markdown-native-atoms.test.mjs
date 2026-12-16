import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("Markdown smart dashes, escaped spaces and hard breaks retain exact spellings", () => {
  const source = "Ranges 10--20 and result---clearly---was good. Dr.\\ Smith.\nFirst line\\\nSecond line  \nThird line.\n`code -- \\ ` and $x--y$ and https://example.org/a--b.\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  const hardBreaks = [];
  const literals = [];
  doc.descendants(node => { if (node.type.name === "hard_break") hardBreaks.push(node.attrs.raw); if (node.type.name === "literal") literals.push(node.attrs.raw); });
  assert.deepEqual(hardBreaks, ["\\\n", "  \n"]);
  assert.deepEqual(literals.filter(raw => raw === "--" || raw === "---" || raw === "\\ "), ["--", "---", "---", "\\ "]);
  const map = createPositionMap(doc, source, "markdown");
  let target;
  doc.descendants((node, pos) => {
    if (!target && node.isText && node.text.startsWith("Ranges")) target = { from: pos, to: pos + 6 };
  });
  assert.ok(target);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("Span", target.from, target.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "markdown", map, transactions: [tr] });
  assert.equal(result.source, source.replace("Ranges", "Span"));
});
