import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonDiagnostics, comparisonReport } from './comparison-report.mjs';
const fixture = () => {
  const header = {type:'run',hardware:{cpu:'fixture',logicalCpus:4,memoryBytes:1024},revisions:{legacy:{revision:'a'.repeat(40),dirty:false},pm:{revision:'b'.repeat(40),dirty:false}},parameters:{formats:['markdown'],workloads:['short'],trials:2,timeoutMs:1000,keys:2,warmup:1,viewport:{width:1280,height:900},headless:true}};
  const rows = [header];
  for (let pair=0;pair<2;pair++) for(const [orderIndex,variant] of (pair%2?['pm','legacy']:['legacy','pm']).entries()) rows.push({type:'trial',format:'markdown',workload:'short',pair,orderIndex,variant,status:'ok',sourceSha256:'c'.repeat(64),sourceChars:12,browser:{name:'chromium',version:'123'},coldMs:pair+1,workMs:[1,4],paintMs:[5,8],geometry:{font:'16px serif',width:760,anchorWidth:680,lineHeight:'24px',scrollShift:0,blockShift:0},undo:true,redo:true});
  return rows;
};
const report = rows => comparisonReport(rows.map(row=>JSON.stringify(row)).join('\n'));
test('complete alternating pairs use nearest-rank medians and p95',()=>{
  const result=report(fixture()).groups[0].variants.pm;
  assert.equal(result.workMs.count,4);
  assert.equal(result.workMs.median,1);
  assert.equal(result.workMs.p95,4);
  assert.equal(result.coldMs.median,1);
});
for(const [name,mutate] of [
  ['missing',rows=>rows.pop()],
  ['duplicate',rows=>{rows[2]=rows[1];}],
  ['failed',rows=>{rows[1].status='failed';}],
  ['dirty',rows=>{rows[0].revisions.pm.dirty=true;}],
  ['digest',rows=>{rows[2].sourceSha256='d'.repeat(64);}],
  ['undo',rows=>{rows[1].undo=false;}],
  ['redo',rows=>{rows[1].redo=null;}],
  ['browser',rows=>{rows[2].browser.version='other';}],
  ['font',rows=>{rows[2].geometry.font='18px serif';}],
  ['width',rows=>{rows[2].geometry.width=762;}],
  ['anchor width',rows=>{delete rows[2].geometry.anchorWidth;}],
  ['line height',rows=>{rows[2].geometry.lineHeight='normal';}],
  ['movement',rows=>{rows[2].geometry.blockShift=2;}],
  ['sample count',rows=>{rows[1].workMs=[];}],
  ['sample number',rows=>{rows[1].paintMs=[-1,2];}],
  ['parameters',rows=>{rows[0].parameters.keys=0;}],
  ['extra header',rows=>rows.push(rows[0])],
]) test(`rejects ${name}`,()=>{const rows=fixture();mutate(rows);assert.throws(()=>report(rows));});
test('geometry allows at most one pixel of paired variation',()=>{const rows=fixture();rows[2].geometry.width+=1;assert.equal(report(rows).groups.length,1);});

const diagnostic = rows => comparisonDiagnostics(rows.map(row=>JSON.stringify(row)).join('\n'));
const twoGroups = () => {
  const rows=fixture(); rows[0].parameters.workloads=['short','book'];
  rows.push(...fixture().slice(1).map(row=>({...row,workload:'book'})));
  return rows;
};
test('diagnostics preserves complete groups but never times a failed group',()=>{
  const rows=twoGroups(); rows[5]={...rows[5],status:'failed',failure:'timeout',stage:'trial'};
  const result=diagnostic(rows);
  assert.equal(result.status,'failed');
  assert.equal(result.groups[0].variants.pm.workMs.count,4);
  assert.equal(result.groups[1].variants,undefined);
  assert.deepEqual(result.groups[1].statusCounts,{failed:1,ok:3});
  assert.deepEqual(result.groups[1].reasons,['Trial timeout']);
  assert.throws(()=>report(rows));
});
test('a truncated final group reports missing rows without paired timing',()=>{
  const rows=twoGroups(); rows.pop();
  const result=diagnostic(rows);
  assert.equal(result.status,'failed');
  assert.equal(result.groups[0].status,'ok');
  assert.equal(result.groups[1].variants,undefined);
  assert.equal(result.groups[1].statusCounts.missing,1);
});
test('diagnostics reuses strict history and geometry validation',()=>{
  const rows=twoGroups(); rows[1].undo=false;
  const result=diagnostic(rows);
  assert.equal(result.groups[0].status,'failed');
  assert.equal(result.groups[0].variants,undefined);
  assert.equal(result.groups[1].status,'ok');
});
for (const [name,mutate] of [
  ['dirty header',rows=>{rows[0].revisions.pm.dirty=true;}],
  ['duplicate',rows=>{rows[2]=rows[1];}],
  ['out of order groups',rows=>{[rows[1],rows[5]]=[rows[5],rows[1]];}],
  ['extra row',rows=>{rows.push(rows[1]);}],
]) test(`diagnostics rejects ${name}`,()=>{const rows=twoGroups();mutate(rows);assert.throws(()=>diagnostic(rows));});
