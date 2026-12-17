import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const [source, needle, hidden] of [
  ['#box(fill: aqua.lighten(60%), text(bottom-edge: "descender")[gjpqy])', 'gjpqy', 'bottom-edge:'],
  ['#text(overhang: false)["Quoted text" starts here."]', 'Quoted text', '#text('],
  ['#scale(x: -100%, reflow: true)[This is mirrored.]', 'mirrored', '#scale('],
  ['#skew(ax: -12deg)[\n  This is some fake italic text.\n]', 'fake italic', '#skew('],
  ['#list(\n tight: false,\n [First item],\n [Second item],\n)', 'First item', 'tight: false'],
  ['- First point <point-one>\n- Second point', 'First point', '<point-one>'],
  ['Inter-?national words break at the soft hyphen.', 'national', '-?'],
]) {
  test(`native Typst prose preserves ${hidden}`, () => {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    assert.equal(doc.textContent.includes(hidden), false);
    let from = null;
    doc.descendants((node, pos) => { if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle); });
    assert.equal(Number.isInteger(from), true);
    const before = EditorState.create({ schema, doc });
    const transaction = before.tr.insertText("Revised", from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [transaction] });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source.replace(needle, "Revised"));
  });
}

import { scanTypstLiteralLayout } from "../../web/src/lib/prosemirror/typst-literal-layout.js";
test("literal layout scanner accepts other bounded numeric and color values", () => {
  for (const source of [
    '#box(fill: red.darken(25%), text(bottom-edge: 2pt)[Other text])',
    '#box(fill: blue, text(bottom-edge: "baseline")[Other text])',
    '#scale(x: -75%, reflow: false)[Other text]',
    '#scale(x: 125%)[Other text]',
    '#skew(ax: 0.25rad)[Other text]',
    '#skew(ax: 8deg)[Other text]',
  ]) {
    const spans = scanTypstLiteralLayout(source);
    assert.equal(spans.length, 1);
    assert.equal(source.slice(spans[0].contentFrom, spans[0].contentTo), 'Other text');
    assert.equal(spans[0].to, source.length);
  }
  for (const source of ['#scale(x: compute())[Other text]', '#skew(ax: angle)[Other text]', '#box(fill: custom(), text(bottom-edge: "baseline")[Other text])']) {
    assert.equal(scanTypstLiteralLayout(source).length, 0);
  }
});
