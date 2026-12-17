import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { nodeSpecs,markSpecs,parse } from '../../web/src/lib/prosemirror/core.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
const schema=new Schema({nodes:nodeSpecs,marks:markSpecs});
for(const format of ['latex','typst','markdown','quarto'])for(const cluster of ['e\u0301','😀','👩🏽‍🔬','🇨🇦']) {
  test(`${format} selection maps cluster interiors without authorizing edits: ${cluster}`,()=>{
    const comment=format==='latex'?'% hidden\n':format==='typst'?'// hidden\n':'<!-- hidden -->\n';
    for(const prefix of ['',comment]) {
      const source=prefix+'Before '+cluster+' after.';
      const doc=schema.nodeFromJSON(parse(source,format));
      const map=createPositionMap(doc,source,format);
      const start=source.indexOf(cluster),end=start+cluster.length;
      for(let at=start+1;at<end;at++) {
        assert.equal(map.toVisual(at),null,'edit mapping remains exact');
        assert.equal(map.toVisualCaret(at,-1),map.toVisual(start,-1));
        assert.equal(map.toVisualCaret(at,1),map.toVisual(end,1));
      }
      assert.equal(map.toVisualCaret(start),map.toVisual(start));
    }
  });
}
test('native escapes and failed mappings are not broadened by caret mapping',()=>{
  const source=String.raw`Before \textbf{A \& B} after.`;
  const doc=schema.nodeFromJSON(parse(source,'latex'));
  const map=createPositionMap(doc,source,'latex');
  const offset=source.indexOf('\\&')+1;
  assert.equal(map.toVisualCaret(offset),map.toVisual(offset));
  assert.equal(map.toVisualCaret(Infinity),null);
  assert.equal(map.toVisualCaret(-100),map.toVisual(-100));
});

test('selection recovery does not cross a failed text mapping',()=>{
  const doc=schema.nodeFromJSON(parse('Actual e\u0301 text.','markdown'));
  const source='Unrelated e\u0301 source.';
  const map=createPositionMap(doc,source,'markdown');
  const inside=source.indexOf('e\u0301')+1;
  assert.equal(map.toVisual(inside),null);
  assert.equal(map.toVisualCaret(inside,-1),null);
  assert.equal(map.toVisualCaret(inside,1),null);
});

for(const format of ['markdown','quarto']) {
  for(const prefix of [String.raw`A \* `,'A &amp; ']) test(`${format} literal surrogate after mapped spelling ${prefix}`,()=>{
    const source=prefix+'😀 B';
    const doc=schema.nodeFromJSON(parse(source,format));
    const map=createPositionMap(doc,source,format);
    const start=source.indexOf('😀');
    assert.equal(map.toVisual(start+1),null);
    assert.equal(map.toVisualCaret(start+1,-1),map.toVisual(start,-1));
    assert.equal(map.toVisualCaret(start+1,1),map.toVisual(start+2,1));
  });
  test(`${format} entity interiors remain protected`,()=>{
    const source='A &#128512; B';
    const doc=schema.nodeFromJSON(parse(source,format));
    const map=createPositionMap(doc,source,format);
    for(let at=source.indexOf('&#')+1;at<source.indexOf(';');at++) {
      assert.equal(map.toVisualCaret(at,-1),map.toVisual(at,-1));
      assert.equal(map.toVisualCaret(at,1),map.toVisual(at,1));
    }
  });
}
