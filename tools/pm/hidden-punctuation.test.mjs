import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { parse, serialize, nodeSpecs, markSpecs } from '../../web/src/lib/prosemirror/core.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
import { createSnapshotCache } from '../../web/src/lib/prosemirror/snapshot.js';
const schema=new Schema({nodes:nodeSpecs,marks:markSpecs});
const docFor=(source,format)=>schema.nodeFromJSON(parse(source,format));
const fixture=format=>{
  const comment=index=>format==='latex'?`% hidden ${index}\nContinued context.`:format==='typst'?`// hidden ${index}\nContinued context.`:`<!-- hidden ${index} --> continued context.`;
  const body=`Earlier context. ${comment(1)}\n\nTypingword next word.\n\nLater context. ${comment(2)}\n\nFinal suffix.`;
  return format==='latex'?`\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`:body+'\n';
};
function equivalent(actual,source,format) {
  const fresh=docFor(source,format),map=createPositionMap(fresh,source,format);
  assert.equal(serialize(actual.doc.toJSON(),format),source);
  assert.equal(actual.doc.textContent,fresh.textContent);
  assert.equal(JSON.stringify(actual.map.spans),JSON.stringify(map.spans));
  for(let at=0;at<=source.length;at++)for(const assoc of [-1,1]) {
    assert.equal(actual.map.toVisual(at,assoc),map.toVisual(at,assoc),`native ${at}/${assoc}`);
    assert.equal(actual.map.toVisualCaret(at,assoc),map.toVisualCaret(at,assoc),`caret ${at}/${assoc}`);
  }
  for(let at=0;at<=fresh.content.size;at++)for(const assoc of [-1,1])assert.equal(actual.map.toSource(at,assoc),map.toSource(at,assoc),`visual ${at}/${assoc}`);
}
for(const format of ['latex','typst','markdown','quarto']) {
  test(`${format}: repeated incremental sentence punctuation preserves surrounding hidden comments`,()=>{
    let parses=0,maps=0,source=fixture(format);
    const cache=createSnapshotCache({parse:value=>{parses++;return docFor(value,format);},map:(doc,value)=>{maps++;return createPositionMap(doc,value,format);}});
    let live=cache.get(source).doc;
    assert.equal(cache.get(source).map.spans.length>=2,true);
    let offset=source.indexOf('Typingword')+'Typingword'.length;
    for(const character of 'a, b. '.repeat(3)) {
      const base=cache.get(source),before=EditorState.create({schema,doc:live});
      const tr=before.tr.insertText(character,base.map.toVisual(offset,1));
      const after=before.apply(tr);
      const expected=source.slice(0,offset)+character+source.slice(offset);
      const plan={source:expected,changes:[{from:offset,to:offset,expected:'',insert:character}]};
      const next=cache.advancePlainWordEdit({source,plan,beforeDoc:before.doc,afterDoc:after.doc,format,transactions:[tr]});
      assert.equal(Boolean(next),true,`character ${JSON.stringify(character)} advances`);
      assert.equal(parses,1,'one authoritative parse');
      assert.equal(maps,1,'one complete position map');
      equivalent(next,expected,format);
      source=expected;live=after.doc;offset++;
    }
  });
  test(`${format}: potential comment starts decline incremental advancement`,()=>{
    const starts=format==='latex'?['%']:format==='typst'?['//','/*']:['<!--'];
    for(const insert of starts) {
      const source=fixture(format),cache=createSnapshotCache({parse:value=>docFor(value,format),map:(doc,value)=>createPositionMap(doc,value,format)});
      const base=cache.get(source),before=EditorState.create({schema,doc:base.doc});
      const offset=source.indexOf('Typingword')+4;
      const tr=before.tr.insertText(insert,base.map.toVisual(offset,1)),after=before.apply(tr);
      const plan={source:source.slice(0,offset)+insert+source.slice(offset),changes:[{from:offset,to:offset,expected:'',insert}]};
      assert.equal(cache.advancePlainWordEdit({source,plan,beforeDoc:before.doc,afterDoc:after.doc,format,transactions:[tr]})===null,true,insert);
    }
  });
}
