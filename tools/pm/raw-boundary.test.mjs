import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const cases = [
  {
    name: "Typst line length",
    source: "Before stays.\n\n#line(length: 100%)\n#line(length: 4cm, stroke: 2pt + maroon)\n\nAfter stays.\n",
    target: "#line(length: 4cm, stroke: 2pt + maroon)",
  },
  {
    name: "Typst image height",
    source: "Before stays.\n\n#image(\"figure.png\", width: 60%)\n#image(\"figure.png\", height: 3cm)\n\nAfter stays.\n",
    target: "#image(\"figure.png\", height: 3cm)",
  },
  {
    name: "Typst conditional",
    source: "Before stays.\n\n#let n = 3\n#if n > 2 [\n  Many.\n] else [\n  Few.\n]\n\nAfter stays.\n",
    target: "#if n > 2 [",
  },
  {
    name: "Typst context expression",
    source: "Before stays.\n\n#set text(lang: \"de\")\n#context text.lang\n\nAfter stays.\n",
    target: "#context text.lang",
  },
  {
    name: "Typst CSV table",
    source: "Before stays.\n\n#let rows = csv(\"data.csv\")\n#table(\n  columns: rows.first().len(),\n  table.header(..rows.first().map(h => strong(h))),\n  ..rows.slice(1).flatten(),\n)\n\nAfter stays.\n",
    target: "#table(",
  },
];

function findRaw(doc, startsWith) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.type.name === "raw_block" && String(node.attrs.value).trimStart().startsWith(startsWith)) found = { node, pos };
  });
  return found;
}

function apply(source, changes) {
  let result = source;
  for (const change of [...changes].reverse()) {
    assert.equal(result.slice(change.from, change.to), change.expected);
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

test("deleting Typst raw objects yields a fresh source map for dependent blocks", () => {
  for (const { name, source, target } of cases) {
    const beforeDoc = schema.nodeFromJSON(parse(source, "typst"));
    const before = EditorState.create({ schema, doc: beforeDoc });
    const object = findRaw(before.doc, target);
    assert.ok(object, `${name}: target is a source-owned raw block`);
    const tr = before.tr.delete(object.pos, object.pos + object.node.nodeSize);
    const after = before.apply(tr);
    const plan = planTransaction({
      before,
      after,
      source,
      format: "typst",
      map: createPositionMap(before.doc, source, "typst"),
      transactions: [tr],
    });
    assert.ifError(plan.reason && new Error(`${name}: ${plan.reason}`));
    assert(Array.isArray(plan.changes), `${name}: deletion has a guarded source plan`);
    assert.equal(apply(source, plan.changes), plan.source, `${name}: planned result matches its source`);
    assert(!plan.source.includes(target), `${name}: target object is removed from native source`);

    assert.ok(transactionChangesContextDefinition([tr], "typst"));
    const parsed = schema.nodeFromJSON(parse(plan.source, "typst"));
    const freshDoc = applyProjectionUpdate(after.tr, parsed).doc;
    assert.ok(freshDoc.eq(parsed));
    assert.equal(serialize(freshDoc.toJSON(), "typst"), plan.source, `${name}: fresh parse serializes losslessly`);
    const map = createPositionMap(freshDoc, plan.source, "typst");
    const afterAt = plan.source.indexOf("After stays.");
    let visualAt = null;
    freshDoc.descendants((node, pos) => {
      if (visualAt == null && node.isText && node.text.includes("After stays.")) visualAt = pos + node.text.indexOf("After stays.");
    });
    assert.notEqual(visualAt, null, `${name}: dependent trailing prose is editable after reparse`);
    assert.equal(map.toSource(visualAt), afterAt, `${name}: fresh map points to exact trailing source`);

    const freshState = EditorState.create({ schema, doc: freshDoc });
    const insertionAt = visualAt + "After stays.".length;
    const typing = freshState.tr.insertText(" Next", insertionAt);
    const typed = planTransaction({
      before: freshState,
      after: freshState.apply(typing),
      source: plan.source,
      format: "typst",
      map,
      transactions: [typing],
    });
    assert.ifError(typed.reason && new Error(`${name} after reparse: ${typed.reason}`));
    assert.equal(typed.source, plan.source.replace("After stays.", "After stays. Next"), `${name}: immediate typing uses fresh ownership`);
  }
});
