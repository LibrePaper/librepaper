import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const native = {
  latex: { nested: String.raw`\textbf{Alpha \emph{Beta}}`, repeated: String.raw`\textbf{Word} and \textbf{Word}`, single: String.raw`\textbf{Word}` },
  typst: { nested: '*Alpha _Beta_*', repeated: '*Word* and *Word*', single: '*Word*' },
  markdown: { nested: '**Alpha *Beta***', repeated: '**Word** and **Word**', single: '**Word**' },
  quarto: { nested: '**Alpha *Beta***', repeated: '**Word** and **Word**', single: '**Word**' },
};
function planned(source, format, offset, length, replacement) {
  const json = parse(source, format), doc = schema.nodeFromJSON(json);
  assert.equal(serialize(json, format), source, 'JSON projection round-trips');
  assert.equal(serialize(doc.toJSON(), format), source, 'PM projection round-trips');
  const map = createPositionMap(doc, source, format);
  const from = map.toVisual(offset, 1), to = map.toVisual(offset + length, -1);
  assert.equal(Number.isInteger(from) && Number.isInteger(to), true, 'source endpoints have surface owners');
  assert.equal(map.toSource(from, 1), offset, 'left endpoint belongs to selected prose');
  assert.equal(map.toSource(to, -1), offset + length, 'right endpoint belongs to selected prose');
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const plan = planTransaction({ before, after: before.apply(transaction), source, format, map, transactions: [transaction] });
  assert.equal(plan.reason, undefined);
  assert.equal(serialize(parse(plan.source, format), format), plan.source);
  return plan.source;
}
for (const [format, wrappers] of Object.entries(native)) {
  test(`${format}: nested wrappers preserve exact first and last character ownership`, () => {
    const source = `Before ${wrappers.nested} after.`;
    for (const word of ['Alpha', 'Beta']) {
      for (const local of [0, word.length - 1]) {
        const offset = source.indexOf(word) + local;
        assert.equal(planned(source, format, offset, 1, 'X'), source.slice(0, offset) + 'X' + source.slice(offset + 1));
        const json = parse(source, format);
        let changed = false;
        const edit = node => {
          if (!changed && node.type === 'text' && node.text.includes(word)) {
            const at = node.text.indexOf(word) + local;
            node.text = node.text.slice(0, at) + 'X' + node.text.slice(at + 1);
            changed = true;
          }
          for (const child of node.content || []) edit(child);
        };
        edit(json);
        assert.equal(changed, true);
        assert.equal(serialize(json, format), source.slice(0, offset) + 'X' + source.slice(offset + 1), 'JSON wrappers serialize the same native edit as PM wrappers');
      }
    }
  });
  test(`${format}: repeated equal wrappers have independent native owners`, () => {
    const source = `Before ${wrappers.repeated} after.`;
    const first = source.indexOf('Word'), second = source.indexOf('Word', first + 4);
    for (const offset of [first, second]) {
      assert.equal(planned(source, format, offset, 4, 'Revised'), source.slice(0, offset) + 'Revised' + source.slice(offset + 4));
    }
  });
  test(`${format}: an emptied formatting wrapper disappears`, () => {
    const source = `Before ${wrappers.single} after.`;
    assert.equal(planned(source, format, source.indexOf('Word'), 4, ''), 'Before  after.');
  });
}
for (const [wrapped, text, emptied] of [
  [String.raw`\epigraph{Quotation}{Author}`, 'Quotation', String.raw`\epigraph{}{Author}`],
  [String.raw`\lettrine[lines=2]{T}{he}`, 'he', String.raw`\lettrine[lines=2]{T}{}`],
  [String.raw`\hypertarget{anchor}{Target}`, 'Target', String.raw`\hypertarget{anchor}{}`],
]) {
  test(`empty structural source wrappers remain owned: ${wrapped}`, () => {
    const source = `Before ${wrapped} after.`;
    assert.equal(planned(source, 'latex', source.indexOf(text), text.length, ''), `Before ${emptied} after.`);
  });
}
