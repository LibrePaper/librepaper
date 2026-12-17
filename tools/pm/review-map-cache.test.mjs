import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { parse, nodeSpecs, markSpecs } from '../../web/src/lib/prosemirror/core.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
import { cachedReviewMap, createReviewPlugin, updateReview } from '../../web/src/lib/prosemirror/review.js';
const schema = new Schema({nodes:nodeSpecs,marks:markSpecs});
const source = 'First paragraph.\n\nSecond paragraph.';
const doc = schema.nodeFromJSON(parse(source,'markdown'));
const map = createPositionMap(doc,source,'markdown');
const candidate = {source,format:'markdown',doc,map};
const review = {source,format:'markdown',comments:[{id:'one',from:0,to:5}]};
test('only exact source, format and positional structure use cached map',()=>{
  assert.equal(cachedReviewMap(doc,review,candidate) === map,true);
  assert.equal(cachedReviewMap(doc,{...review,source:source+'x'},candidate),null);
  assert.equal(cachedReviewMap(doc,{...review,format:'quarto'},candidate),null);
  const state = EditorState.create({schema,doc});
  const changed = state.apply(state.tr.insertText('x',2)).doc;
  assert.equal(cachedReviewMap(changed,review,candidate),null);
  const blank = schema.nodes.doc.create(doc.attrs,[schema.nodes.paragraph.create(),...doc.content.content]);
  assert.equal(cachedReviewMap(blank,review,candidate),null);
});
test('review metadata updates query current cache while mapped edits remain local',()=>{
  let calls=0, reads=0;
  const counted={...map,toVisual(...args){reads++;return map.toVisual(...args);}};
  const plugin=createReviewPlugin(review,()=>{calls++;return {...candidate,map:counted};});
  let state=EditorState.create({schema,doc,plugins:[plugin]});
  assert.equal(reads>0,true);
  const beforeCalls=calls;
  state=state.apply(state.tr.insertText('x',2));
  assert.equal(calls,beforeCalls,'mapped local transactions do not requery or retain old snapshots');
  const view={state,dispatch(tr){this.state=this.state.apply(tr);}};
  updateReview(view,review);
  assert.equal(calls,beforeCalls+1);
});

import { createSnapshotCache } from '../../web/src/lib/prosemirror/snapshot.js';
test('review lookup is cache-hit-only and rejects formats at the editor boundary',()=>{
  let parses=0;
  const cache=createSnapshotCache({parse(){parses++;return doc;},map(){return map;}});
  const lookup=(value,format)=>format==='markdown'?cache.peek(value):null;
  assert.equal(lookup(source,'markdown'),undefined);
  assert.equal(parses,0);
  cache.get(source);
  assert.equal(lookup(source,'markdown').source,source);
  assert.equal(lookup(source,'typst'),null);
  cache.clear();
  assert.equal(lookup(source,'markdown'),undefined);
  assert.equal(parses,1);
});

import { keepsMappedComments } from '../../web/src/lib/prosemirror/review.js';
test('only comments-only review may preserve mapped decorations after verified fast edits',()=>{
  assert.equal(keepsMappedComments(review),true);
  for(const extra of [
    {clean:true},{tracked:true},{suggestOnly:true},{authors:[{from:0,to:1}]},
    {authors:{spans:[{from:0,to:1}]}},{changes:[{id:'one'}]},
    {changes:{changes:[{id:'one'}]}},{changes:{gaps:[{at:1}]}},{gaps:[{at:1}]},
  ]) assert.equal(keepsMappedComments({...review,...extra}),false);
  assert.equal(keepsMappedComments({comments:[]}),false);
  assert.equal(keepsMappedComments(null),false);
});
test('mapped comments survive a verified local insertion before a fresh host update',()=>{
  const target={...review,comments:[{id:'two',from:source.indexOf('Second'),to:source.indexOf('Second')+6}]};
  let calls=0;
  const plugin=createReviewPlugin(target,()=>{calls++;return candidate;});
  let state=EditorState.create({schema,doc,plugins:[plugin]});
  const initialCalls=calls;
  const tr=state.tr.insertText('x',2);
  state=state.apply(tr);
  const decorations=plugin.props.decorations(state).find();
  assert.equal(decorations.length,1);
  assert.equal(decorations[0].from,map.toVisual(target.comments[0].from)+1);
  assert.equal(calls,initialCalls);
});
