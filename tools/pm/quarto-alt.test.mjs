import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { nodeSpecs, markSpecs, parse, serialize } from '../../web/src/lib/prosemirror/core.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
import { planTransaction } from '../../web/src/lib/prosemirror/planner.js';
import { quartoVisibleTextFields, replaceQuartoVisibleText } from '../../web/src/lib/prosemirror/quarto-caption.js';
const schema = new Schema({nodes:nodeSpecs,marks:markSpecs});
const cell = '```{r}\n#| fig-alt: |\n#|   Blue dots indicate observations.  \n#|   A line indicates their trend.\nplot(x)\n```';
for (const eol of ['\n', '\r\n']) test('multiline alt prose retains native prefixes through consecutive edits ' + JSON.stringify(eol), () => {
  let source = `Before stays.\n\n${cell}\n\nAfter stays.\n`.replaceAll("\n", eol);
  for (const [old,next] of [['Blue','Red'],['trend','pattern']]) {
    const doc=schema.nodeFromJSON(parse(source,'quarto'));
    assert.equal(serialize(doc.toJSON(),'quarto'),source);
    let at;
    doc.descendants((node,pos)=>{if(node.isText&&node.text.includes(old))at=pos+node.text.indexOf(old);});
    assert.equal(typeof at,'number');
    const before=EditorState.create({schema,doc});
    const tr=before.tr.insertText(next,at,at+old.length);
    const plan=planTransaction({before,after:before.apply(tr),source,format:'quarto',map:createPositionMap(doc,source,'quarto'),transactions:[tr]});
    assert.equal(plan.reason,undefined);
    assert.equal(plan.source,source.replace(old,next));
    source=plan.source;
  }
});
test('alt field extraction and source replacement retain padding and field meaning',()=>{
  const fields=quartoVisibleTextFields(cell);
  assert.equal(fields.map(field=>field.kind).join(','),'fig-alt,fig-alt');
  assert.equal(replaceQuartoVisibleText(cell,fields,fields.map(field=>field.value.replace('Blue','Green'))),cell.replace('Blue','Green'));
  const updated=cell.replace('trend','direction');
  assert.equal(serialize(parse(updated,'quarto'),'quarto'),updated);
});
