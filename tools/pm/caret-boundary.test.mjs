import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { nodeSpecs, markSpecs } from '../../web/src/lib/prosemirror/core.js';
import { graphemeSelection } from '../../web/src/lib/prosemirror-shared/caret-boundary.js';
const schema=new Schema({nodes:nodeSpecs,marks:markSpecs});
for(const text of ['e\u0301','😀','👩‍🔬','👍🏽','🇨🇦']) test(`caret never splits ${text}`,()=>{
  const doc=schema.node('doc',{},[schema.node('paragraph',{},schema.text(text+' tail'))]);
  for(let offset=1;offset<text.length;offset++) {
    const caret=graphemeSelection(doc,1+offset,1+offset);
    assert.equal(caret.empty,true);
    assert.equal(caret.head,1+text.length);
    const range=graphemeSelection(doc,1+offset,1+text.length);
    assert.equal(range.anchor,1);
    assert.equal(range.head,1+text.length);
  }
});
test('cluster split across mark boundary still has one caret unit',()=>{
  const doc=schema.node('doc',{},[schema.node('paragraph',{},[schema.text('e',[schema.marks.strong.create()]),schema.text('\u0301 tail')])]);
  const before=JSON.stringify(doc.toJSON());
  assert.equal(graphemeSelection(doc,2,2).head,3);
  assert.equal(JSON.stringify(doc.toJSON()),before);
});
test('reverse ranges, bidi text and tabs retain safe endpoint direction',()=>{
  const doc=schema.node('doc',{},[schema.node('paragraph',{},schema.text('e\u0301\tאבג'))]);
  const selection=graphemeSelection(doc,7,2,1,-1);
  assert.equal(selection.anchor,7);
  assert.equal(selection.head,1);
});

import { foldedSearchText } from '../../web/src/lib/prosemirror-shared/caret-boundary.js';
test('locale-fold expansion retains original UTF16 search coordinates',()=>{
  const text='İ 😀 target';
  const folded=foldedSearchText(text);
  const at=folded.value.indexOf('target');
  assert.equal(text.slice(folded.starts[at],folded.ends[at+5]),'target');
});
