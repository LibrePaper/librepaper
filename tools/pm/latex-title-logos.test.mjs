import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { parse, serialize, nodeSpecs, markSpecs } from '../../web/src/lib/prosemirror/core.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
import { planTransaction } from '../../web/src/lib/prosemirror/planner.js';
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const logo of ['\\LaTeX', '\\TeX', '\\LaTeXe', '\\LaTeX{}', '\\TeX{}', '\\LaTeXe{}']) {
  test(`editable title prose retains ${logo}`, () => {
    const source = `\\documentclass{article}\n\\newcommand{\\hidden}{Hidden declaration}\n\\title{Learn LibrePaper with ${logo}}\n\\begin{document}\n\\maketitle\n\nBody stays.\n\\end{document}\n`;
    const doc = schema.nodeFromJSON(parse(source, 'latex'));
    assert.equal(serialize(doc.toJSON(), 'latex'), source);
    let at, titles = 0, visible = '';
    doc.descendants((node, pos) => {
      if (node.type.name === 'metadata_title') titles++;
      if (node.isText) { visible += node.text; if (node.text.includes('Learn LibrePaper')) at = pos; }
    });
    assert.equal(titles, 1);
    assert.equal(visible.includes('Hidden declaration'), false);
    assert.equal(typeof at, 'number');
    const map = createPositionMap(doc, source, 'latex');
    const before = EditorState.create({ schema, doc });
    const tr = before.tr.insertText('Explore', at, at + 5);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: 'latex', map, transactions: [tr] });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source.replace('Learn LibrePaper', 'Explore LibrePaper'));
    const reopened = schema.nodeFromJSON(parse(plan.source, 'latex'));
    assert.equal(serialize(reopened.toJSON(), 'latex'), plan.source);
    assert.equal(reopened.textContent, before.apply(tr).doc.textContent);
  });
}
