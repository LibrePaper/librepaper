import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { parse, serialize, nodeSpecs, markSpecs } from '../../web/src/lib/prosemirror/core.js';

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const noteKind of ['cell', 'outside', 'caption']) {
  const captionNote = noteKind === 'caption';
  test(`float prose edits preserve ${noteKind} note`, () => {
    const source = String.raw`\begin{table}
\caption` + (captionNote ? String.raw`[Maize yields]{Maize yields\protect\footnotemark}` : '{Maize yields}') + String.raw`
\begin{tabular}{lr}
Yield` + (noteKind === 'cell' ? String.raw`\tablefootnote{Averages over 2010--2019.}` : '') + String.raw` & 3.2 \\
\end{tabular}
` + (captionNote ? String.raw`\footnotetext{Averages over 2010--2019.}` + '\n' : noteKind === 'outside' ? String.raw`\tablefootnote{Averages over 2010--2019.}` + '\n' : '') + String.raw`\end{table}`;
    let doc = schema.nodeFromJSON(parse(source, 'latex'));
    assert.equal(serialize(doc.toJSON(), 'latex'), source);
    for (const [needle, replacement] of [['Maize yields', 'Wheat yields'], ['Yield', 'Harvest']]) {
      let range;
      doc.descendants((node, pos) => {
        const offset = node.isText ? node.text.indexOf(needle) : -1;
        if (!range && offset >= 0) range = { from: pos + offset, to: pos + offset + needle.length, marks: node.marks };
      });
      assert.ok(range, `editable prose: ${needle}`);
      doc = new Transform(doc).replaceWith(range.from, range.to, schema.text(replacement, range.marks)).doc;
    }
    const expected = source.replace(captionNote ? '{Maize yields\\protect' : '{Maize yields}', captionNote ? '{Wheat yields\\protect' : '{Wheat yields}').replace('\nYield', '\nHarvest');
    assert.equal(serialize(doc.toJSON(), 'latex'), expected);
  });
}
