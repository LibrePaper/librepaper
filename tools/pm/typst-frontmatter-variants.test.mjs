import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { parse, serialize, nodeSpecs, markSpecs } from '../../web/src/lib/prosemirror/core.js';
import { typstFrontmatter } from '../../web/src/lib/prosemirror/typst-frontmatter.js';
import { planTransaction } from '../../web/src/lib/prosemirror/planner.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
const schema=new Schema({nodes:nodeSpecs,marks:markSpecs});
const source='#show: paper.with(\n  authors: ("Ada", [Bert], (name: [Cora], affiliation: [North lab]),),\n  affiliation: [West lab],\n  abstract: "Measured effects.",\n  keywords: ([Rain], "Yield", computed-key),\n)\n\nBody stays.\n';
test('literal variants project once and preserve native delimiters during consecutive edits',()=>{
  const fields=typstFrontmatter(source);
  assert.equal(fields.map(field=>field.kind+'='+field.value).join(';'),'author=Ada;author=Bert;author=Cora;affiliation=North lab;affiliation=West lab;abstract=Measured effects.;keyword=Rain;keyword=Yield');
  let current=source;
  for(const word of ['Ada','Bert','Cora','North','West','Measured','Rain','Yield']) {
    const doc=schema.nodeFromJSON(parse(current,'typst'));
    assert.equal(serialize(doc.toJSON(),'typst'),current);
    let at;
    doc.descendants((node,pos)=>{if(node.isText&&node.text.includes(word))at=pos+node.text.indexOf(word);});
    assert.equal(typeof at,'number',word);
    const before=EditorState.create({schema,doc});
    const tr=before.tr.insertText(word+'x',at,at+word.length);
    const plan=planTransaction({before,after:before.apply(tr),source:current,format:'typst',map:createPositionMap(doc,current,'typst'),transactions:[tr]});
    assert.equal(plan.reason,undefined);
    assert.equal(plan.source,current.replace(word,word+'x'));
    current=plan.source;
  }
});
test('computed fields and mixed markup stay protected rather than partial prose',()=>{
  const prefix='#show: paper.with(abstract: describe(data), affiliation: [#institution], authors: (make-author(), (name: person.name, affiliation: [#place])), keywords: (lookup(), [#key]))';
  assert.equal(typstFrontmatter(prefix).length,0);
  assert.equal(serialize(parse(prefix+'\n\nBody.','typst'),'typst'),prefix+'\n\nBody.');
});
test('quoted abstracts retain string escape boundaries',()=>{
  const prefix=String.raw`#show: paper.with(abstract: "A \"quote\" and \\ path.")`;
  const fields=typstFrontmatter(prefix);
  assert.equal(fields.length,1);
  assert.equal(fields[0].encoding,'string');
  assert.equal(fields[0].value,'A "quote" and \\ path.');
  assert.equal(prefix.slice(fields[0].from,fields[0].to),String.raw`A \"quote\" and \\ path.`);
});

test('quoted abstract planned insertions escape quotes and backslashes exactly',()=>{
  let current=String.raw`#show: paper.with(abstract: "A \"quote\" and \\ path.")`+'\n\nBody stays.\n';
  assert.equal(serialize(parse(current,'typst'),'typst'),current);
  for(const [typed,spelled] of [['"',String.raw`\"`],['\\',String.raw`\\`]]) {
    const doc=schema.nodeFromJSON(parse(current,'typst'));
    let at;
    doc.descendants((node,pos)=>{if(node.isText&&node.text.startsWith('A '))at=pos;});
    assert.equal(typeof at,'number');
    const before=EditorState.create({schema,doc});
    const tr=before.tr.insertText(typed,at+2);
    const plan=planTransaction({before,after:before.apply(tr),source:current,format:'typst',map:createPositionMap(doc,current,'typst'),transactions:[tr]});
    assert.equal(plan.reason,undefined);
    assert.equal(plan.source,current.replace('abstract: "A ','abstract: "A '+spelled));
    assert.equal(serialize(parse(plan.source,'typst'),'typst'),plan.source);
    current=plan.source;
  }
});

test('unsupported string escapes remain hidden',()=>{
  const source=String.raw`#show: paper.with(abstract: "Invalid \q escape", affiliation: "Invalid \n escape")`+'\n\nBody stays.\n';
  assert.equal(typstFrontmatter(source).length,0);
  const doc=schema.nodeFromJSON(parse(source,'typst'));
  assert.equal(doc.textContent.includes('Invalid'),false);
  assert.equal(serialize(doc.toJSON(),'typst'),source);
});

test('bracket metadata keeps edge spaces, whitespace-only names and escaped punctuation',()=>{
  const fields=typstFrontmatter(String.raw`#show: paper.with(authors: ([ Ada ], [   ], [A \[name\] \*literal\*]), affiliation: [ West ], keywords: ([ Rain ],))`);
  assert.equal(fields.map(field=>field.value).join('|'),' Ada |   |A [name] *literal*| West | Rain ');
});
test('new bracket field forms reject markup and generated content',()=>{
  for(const value of ['*bold*','_italic_','$x$','`raw`','@citation','// comment','/* comment */','#generated','<label>','~']) {
    const source=`#show: paper.with(authors: ([${value}],), affiliation: [${value}], keywords: ([${value}],))`;
    assert.equal(typstFrontmatter(source).length,0,value);
  }
});
test('repeated identical author fields preserve identity when clearing and refilling the second',()=>{
  let source='#show: paper.with(authors: ([Same], [Same]))\n\nBody.\n';
  for(const [old,next] of [['Same',''],['','New']]) {
    const doc=schema.nodeFromJSON(parse(source,'typst'));
    let fieldIndex=0,from;
    doc.descendants((node,pos)=>{
      if(node.type.name==='metadata_field'&&node.attrs.kind==='author') {
        if(fieldIndex++===1)from=pos+1;
      }
    });
    assert.equal(typeof from,'number');
    const before=EditorState.create({schema,doc});
    const tr=before.tr.insertText(next,from,from+old.length);
    const plan=planTransaction({before,after:before.apply(tr),source,format:'typst',map:createPositionMap(doc,source,'typst'),transactions:[tr]});
    assert.equal(plan.reason,undefined);
    const expected=old?source.replace('[Same], [Same]','[Same], []'):source.replace('[Same], []','[Same], [New]');
    assert.equal(plan.source,expected);
    source=plan.source;
    assert.equal(serialize(parse(source,'typst'),'typst'),source);
  }
});

test('unmatched markup punctuation stays literal through consecutive field edits',()=>{
  let current='#show: paper.with(title: [Hi], authors: ((name: [Aa], affiliation: [North]),), abstract: [Test], hidden: calculate())\n\nBody stays.\n';
  for(const [needle,typed] of [['Hi','"'],['Aa','('],['Test',')'],['North','“'],['Aa(', 'x'],['Test)', 'y'],['Body',' revised']]) {
    const doc=schema.nodeFromJSON(parse(current,'typst'));
    assert.equal(serialize(doc.toJSON(),'typst'),current);
    let at;
    doc.descendants((node,pos)=>{if(node.isText&&node.text.includes(needle))at=pos+node.text.indexOf(needle)+needle.length;});
    assert.equal(typeof at,'number');
    const before=EditorState.create({schema,doc});
    const tr=before.tr.insertText(typed,at);
    const plan=planTransaction({before,after:before.apply(tr),source:current,format:'typst',map:createPositionMap(doc,current,'typst'),transactions:[tr]});
    assert.equal(plan.source,current.replace(needle,needle+typed));
    current=plan.source;
    assert.equal(serialize(parse(current,'typst'),'typst'),current);
    assert.equal(typstFrontmatter(current).some(field=>field.value.includes('calculate')),false);
  }
});

import { maskTypstMetadataProse, literalTypstMetadataEnd } from '../../web/src/lib/prosemirror/typst-metadata-scan.js';
import { typstSetupEnd, findMetadataTitle } from '../../web/src/lib/prosemirror/metadata-title.js';
test('computed, linked and raw bracket content retains old scan behavior',()=>{
  for(const body of ['[#compute("]")]', '[#link("https://a.org")[Label]]', '[`raw ] text`]', '[/* note */ Text]']) {
    assert.equal(literalTypstMetadataEnd(body,0),null);
    assert.equal(maskTypstMetadataProse(body),body);
  }
});
test('literal URL is not stripped as a source comment',()=>{
  const body='[https://a.org]';
  assert.equal(literalTypstMetadataEnd(body,0),body.length);
  assert.equal(maskTypstMetadataProse(body),body);
});
test('leading setup handles literal punctuation without processing body as setup',()=>{
  const prefix='#show: paper.with(title: [Hi "(], abstract: [Test {])\n';
  const body='\nBody " [ #unrelated( remains untouched.\n';
  assert.equal(typstSetupEnd(prefix+body),prefix.length);
  assert.equal(findMetadataTitle(prefix,'typst').value,'Hi "(');
  assert.equal(serialize(parse(prefix+body,'typst'),'typst'),prefix+body);
});
