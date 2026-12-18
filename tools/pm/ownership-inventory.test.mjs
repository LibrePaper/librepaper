import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Schema } from "prosemirror-model";
import { parseInlineOwnership, nodeSpecs, markSpecs, serialize } from "../../web/src/lib/prosemirror/core.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";

// Frozen offline inventory examples, not generated from the ownership implementation.
const inventory = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const formats = ['latex', 'typst', 'markdown', 'quarto'];
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const selected = inventory.filter(item => formats.includes(item.format) && item.context === 'inline' &&
  typeof item.example === 'string' && !/[\r\n]/.test(item.example));
const counts = Object.fromEntries(formats.map(format => [format, { cases: 0, text: 0, atoms: 0, hidden: 0, opaque: 0, opaqueSourceUnits: 0, expectedProseUnits: 0, unsupportedProseUnits: 0, unsupportedByKind: { atom: 0, hidden: 0, opaque: 0 } }]));

test('inventory selection covers all four inline adapters', () => {
  for (const format of formats) assert.equal(selected.some(item => item.format === format), true, `${format}: no offline inline examples selected`);
});
for (const item of selected) {
  test(`inventory ownership: ${item.id}`, () => {
    const row = counts[item.format];
    row.cases++;
    const projection = projectComments(item.example, item.format);
    const source = projection.text;
    const result = parseInlineOwnership(source, item.format);
    const paragraph = schema.nodes.paragraph.create(null, result.content.map(value => schema.nodeFromJSON(value)));
    assert.equal(result.sourceLength, source.length, `${item.id}: wrong native UTF-16 length`);
    assert.equal(result.visualLength, paragraph.content.size, `${item.id}: wrong visual length`);
    let nativeEnd = 0, visualEnd = 0;
    for (const run of result.runs) {
      const where = `${item.id}: ${run.kind} ${run.sourceFrom}:${run.sourceTo}`;
      assert.equal(['text', 'atom', 'hidden', 'opaque'].includes(run.kind), true, `${where}: unknown run kind`);
      for (const key of ['sourceFrom', 'sourceTo', 'visualFrom', 'visualTo']) assert.equal(Number.isInteger(run[key]), true, `${where}: noninteger ${key}`);
      assert.equal(run.sourceFrom, nativeEnd, `${where}: native gap or overlap`);
      assert.equal(run.visualFrom, visualEnd, `${where}: visual gap or overlap`);
      assert.equal(run.sourceTo >= run.sourceFrom && run.sourceTo <= source.length, true, `${where}: invalid source range`);
      assert.equal(run.visualTo >= run.visualFrom && run.visualTo <= paragraph.content.size, true, `${where}: invalid visual range`);
      const native = source.slice(run.sourceFrom, run.sourceTo);
      if (run.kind === 'text') {
        row.text++;
        assert.equal(run.sourceTo - run.sourceFrom, run.visualTo - run.visualFrom, `${where}: falsely linear text`);
        assert.equal(paragraph.textBetween(run.visualFrom, run.visualTo, '', '\ufffc'), native, `${where}: editable text differs from native bytes`);
      } else if (run.kind === 'hidden') {
        row.hidden++;
        assert.equal(run.visualFrom, run.visualTo, `${where}: hidden syntax consumes visual space`);
      } else if (run.kind === 'atom') {
        row.atoms++;
        const atom = paragraph.nodeAt(run.visualFrom);
        assert.equal(Boolean(atom?.isAtom && !atom.isText), true, `${where}: no actual atom`);
        assert.equal(run.visualTo - run.visualFrom, atom.nodeSize, `${where}: atom width differs`);
        // Marks own surrounding wrapper syntax, not the atom's native spelling.
        const unmarked = atom.toJSON();
        delete unmarked.marks;
        const written = serialize({ type: 'doc', content: [{ type: 'paragraph', content: [unmarked] }] }, item.format);
        assert.equal(written, native, `${where}: atom does not retain its exact native owner`);
      } else {
        row.opaque++;
        row.opaqueSourceUnits += run.sourceTo - run.sourceFrom;
      }
      nativeEnd = run.sourceTo;
      visualEnd = run.visualTo;
    }
    assert.equal(nativeEnd, source.length, `${item.id}: native tail unowned`);
    assert.equal(visualEnd, paragraph.content.size, `${item.id}: visual tail unowned`);
    // For annotated, fully described marked prose, verify the wrappers together
    // with their contents as well as each isolated unmarked atom above.
    if (item.type?.length && result.content.some(value => value.marks?.length) &&
        result.runs.every(run => run.kind !== 'opaque')) {
      const written = serialize({ type: 'doc', content: [paragraph.toJSON()] }, item.format);
      assert.equal(written, source, `${item.id}: complete marked textblock does not retain exact native source`);
    }
    // Inventory hidden entries describe whole spellings that must not appear
    // as editable manuscript text, not a ban on prose inside their native span.
    // This matches edits-lib's textblock includes() contract.
    for (const hidden of item.hidden || []) {
      if (typeof hidden !== 'string' || !hidden.length) continue;
      assert.equal(paragraph.textContent.includes(hidden), false,
        `${item.id}: independently hidden spelling appears as editable text`);
    }
    // Independently supplied type targets quantify unsupported ownership. They
    // never become successful editable coverage merely because parsing returned.
    for (const target of item.type || []) {
      const nativeFrom = target.at - item.offset;
      assert.equal(item.example.slice(nativeFrom, nativeFrom + target.text.length), target.text,
        `${item.id}: independent editable target is outside the selected example`);
      for (let offset = nativeFrom; offset < nativeFrom + target.text.length; offset++) {
        row.expectedProseUnits++;
        const projected = projection.toProjected(offset);
        if (!Number.isInteger(projected)) {
          row.unsupportedProseUnits++;
          row.unsupportedByKind.hidden++;
          continue;
        }
        const run = result.runs.find(run => run.sourceFrom <= projected && projected < run.sourceTo);
        assert.equal(Boolean(run), true, `${item.id}: annotated prose has no ownership`);
        if (run.kind !== 'text') { row.unsupportedProseUnits++; row.unsupportedByKind[run.kind]++; }
      }
    }
  });
}
test.after(() => {
  console.log('OWNERSHIP_INVENTORY ' + JSON.stringify(counts));
});
