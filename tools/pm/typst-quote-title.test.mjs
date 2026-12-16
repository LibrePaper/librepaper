import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { replaceTypstContainerTitle } from "../../web/src/lib/prosemirror/frame-controls.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const source = "#quote(\n  block: true,\n  attribution: [René Descartes],\n)[\n  cogito, ergo sum\n]\n";

test("editing a block quote attribution updates only its literal field and reparses", () => {
  const doc = docFor(source);
  const quote = doc.firstChild;
  assert.equal(quote.type.name, "container");
  assert.equal(quote.attrs.environment, "quote");
  assert.equal(quote.attrs.title, "René Descartes");

  const title = "Simone de Beauvoir";
  const update = replaceTypstContainerTitle(quote.attrs.raw, quote.attrs, title);
  assert.ok(update);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.setNodeMarkup(0, undefined, { ...quote.attrs, ...update, title });
  const planned = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "typst",
    map: createPositionMap(doc, source, "typst"),
    transactions: [transaction],
  });
  assert.equal(planned.reason, undefined, `planner rejected the title edit: ${planned.reason}`);
  assert.equal(planned.source, source.replace("René Descartes", title));
  const reparsed = docFor(planned.source);
  assert.equal(reparsed.firstChild.attrs.title, title);
  assert.equal(reparsed.firstChild.firstChild.textContent, "cogito, ergo sum");
  assert.equal(serialize(reparsed.toJSON(), "typst"), planned.source);
});
