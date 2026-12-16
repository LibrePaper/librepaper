import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("LaTeX noindent stays as a hidden paragraph prefix around editable bold keywords", () => {
  const source = String.raw`\noindent\textbf{Keywords:} causal inference, regression adjustment, bootstrap`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.childCount, 1);
  const paragraph = doc.child(0);
  assert.equal(paragraph.type.name, "paragraph");
  assert.equal(paragraph.attrs.leading, String.raw`\noindent`);
  assert.equal(paragraph.textContent, "Keywords: causal inference, regression adjustment, bootstrap");
  assert.equal(paragraph.child(0).text, "Keywords:");
  assert.equal(paragraph.child(0).marks[0].type.name, "strong");
  assert.equal(serialize(doc.toJSON(), "latex"), source);

  const map = createPositionMap(doc, source, "latex");
  const prefixEnd = String.raw`\noindent`.length;
  assert.equal(map.toVisual(prefixEnd), 1);
  assert.equal(map.toSource(1), source.indexOf("Keywords"));
});

test("noindent preserves whitespace and does not affect ordinary paragraph content", () => {
  const source = "  \\noindent   \\textbf{Keywords:} causal inference\n\nOrdinary prose.";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(doc.attrs.prefix + doc.child(0).attrs.leading, "  \\noindent   ");
  assert.equal(doc.child(0).textContent, "Keywords: causal inference");
  assert.equal(doc.child(1).textContent, "Ordinary prose.");
});
