import assert from 'node:assert/strict';
import { INSERT_ACTIONS, insertionAvailability, buildInsertion, gatherInsertTargets, gatherInsertEnvironments, insertSyntaxContext, isBibliographyPath } from '../../src/lib/insert.js';
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";

await loadOrgSyntaxForTests();
const latex='\\documentclass{article}\n\\bibliography{refs}\n\\begin{document}\n\nContent\n\\end{document}';
const contexts=Object.fromEntries(['latex','typst','markdown','quarto'].map(format=>{
  const text=format==='latex'?latex:format==='typst'?'#bibliography("refs.bib")\n= Intro <intro>\n':'# Intro\n';
  return [format,{format,path:'main.'+({latex:'tex',typst:'typ',markdown:'md',quarto:'qmd'})[format],text,entryText:text,selection:{from:format==='latex'?latex.indexOf('Content'):text.length,to:format==='latex'?latex.indexOf('Content'):text.length,text:''},files:[{path:'refs.bib',text:'@article{smith2020,title={Rivers}}'}],bibliography:[{key:'smith2020'}]}];
}));
assert.equal(new Set(INSERT_ACTIONS.map(a=>a.id)).size,31);
for(const [format,c] of Object.entries(contexts)) {
  const table=buildInsertion('table',{rows:2,columns:2,alignment:'right',caption:'Results',label:'results'},c);
  assert.match(table.text,format==='latex'?/tabular\}\{rr/:format==='typst'?/columns: 2, align: right/:/Results/);
  assert.ok(table.selection.head>table.selection.anchor || format==='latex');
  const code=buildInsertion('inline-math',{},c);assert.match(code.text,format==='markdown'?/data-math-style="inline">x = y/:/\$x = y\$/);
  assert.match(buildInsertion('citation',{keys:['smith2020']},c).text,/smith2020/);
  assert.throws(()=>buildInsertion('table',{rows:-1},c),/Rows/);
  assert.throws(()=>buildInsertion('figure',{src:'x.png',width:'1);danger'},c),/width/);
  assert.throws(()=>buildInsertion('citation',{keys:[]},c),/reference|entry/i);
  const body={...c,selection:{...c.selection,text:'one\ntwo'}};
  assert.match(buildInsertion('bulleted-list',{},body).text,/one[\s\S]*two/);
}
assert.equal(insertionAvailability('heading',{format:'html'}).enabled,false);
const md=contexts.markdown;
assert.match(buildInsertion('footnote',{},md).text,/\[\^note-1\]/);
assert.match(buildInsertion('footnote',{},md).text,/\[\^note-1\]: Note/);
assert.match(buildInsertion('bibliography',{file:'refs.bib'},md).additionalEdits[0].insert,/bibliography: "refs.bib"/);
assert.match(buildInsertion('cross-reference',{target:'intro'},md).text,/\]\(#intro\)/);
assert.match(buildInsertion('label',{label:'foo'},md).text,/<a id="foo"><\/a>/);
const q=contexts.quarto;
assert.match(buildInsertion('theorem',{title:'Result'},q).text,/\{#thm-theorem\}/);
assert.match(buildInsertion('table',{caption:'Data',label:'data'},q).text,/\{#tbl-data\}/);
assert.match(buildInsertion('display-math',{numbered:true,label:'model'},q).text,/\{#eq-model\}/);
assert.match(buildInsertion('toc',{},q).additionalEdits[0].insert,/toc: true/);
const tex=contexts.latex;
assert.ok(buildInsertion('table',{},tex).additionalEdits.some(e=>e.insert.includes('booktabs')));
assert.ok(buildInsertion('theorem',{},tex).additionalEdits.some(e=>e.insert.includes('newtheorem')));
assert.match(buildInsertion('figure',{src:'plot.png',width:'80%',caption:'Caption'},tex).text,/width=0.8\\linewidth/);
assert.match(buildInsertion('display-math',{numbered:false},tex).text,/equation\*/);
assert.match(buildInsertion('heading',{title:'A & B',label:'sec-results'},tex).text,/A \\& B.*\\label\{sec-results\}/);
const typ=contexts.typst;
assert.match(buildInsertion('heading',{numbered:true,label:'h'},typ).text,/numbering: "1.1".*<h>/);
assert.match(buildInsertion('citation',{keys:['smith2020'],style:'narrative'},typ).text,/form: "prose"/);
assert.match(buildInsertion('display-math',{numbered:true,label:'eq'},typ).text,/block: true, numbering: "\(1\)"/);
assert.match(buildInsertion('table',{header:true},typ).text,/table.header\(/);
for(const format of ['markdown','quarto','typst']) {
  const text='```python\nx = 1\n';const c={format,text,selection:{from:text.length,to:text.length,text:''}};
  assert.equal(insertSyntaxContext(c),'code');assert.equal(insertionAvailability('table',c).enabled,false);
}
const math={...md,text:'$ x + ',selection:{from:6,to:6,text:''}};
assert.equal(insertSyntaxContext(math),'math');assert.equal(insertionAvailability('heading',math).enabled,false);
assert.equal(insertionAvailability('display-math',math).enabled,false);
assert.deepEqual(gatherInsertTargets({format:'latex',text:'\\section{No label}\n\\label{real}'}).map(t=>t.id),['real']);
assert.deepEqual(gatherInsertTargets({format:'markdown',text:'# Intro\n# Intro'}).map(t=>t.id),['intro','intro-1']);
assert.deepEqual(gatherInsertEnvironments({format:'typst',text:'#let boxed(body) = block(body)'}),['boxed']);
assert.throws(()=>buildInsertion('custom-environment',{environment:'unknown'},tex),/not defined/);
const envContext={...tex,text:tex.text,entryText:tex.text.replace('\\begin{document}','\\newenvironment{boxer}[2][Default]{}{}\n\\begin{document}')};
assert.match(buildInsertion('custom-environment',{environment:'boxer',arguments:['Title','12pt']},envContext).text,/\\begin\{boxer\}\[Title\]\{12pt\}/);
assert.throws(()=>buildInsertion('custom-environment',{environment:'boxer'},envContext),/argument 2/);
const typEnv={...typ,text:'#let boxed(width, body) = block(width: width, body)\n'};
assert.match(buildInsertion('custom-environment',{environment:'boxed',arguments:['80%']},typEnv).text,/#boxed\(80%, \[Content\.\]\)/);
const colContext=overrides=>({format:'latex',path:'main.tex',entryPath:'main.tex',text:'',entryText:'',selection:{from:0,to:0,text:''},...overrides});
const bareText='Plain text with no LaTeX structure.';
const noBegin='\\documentclass{article}\n\nBody.';
const withBegin=buildInsertion('columns',{},colContext({text:latex,entryText:latex}));
assert.equal(withBegin.additionalEdits[0].path,'main.tex');
assert.equal(withBegin.additionalEdits[0].from,latex.indexOf('\\begin{document}'));
assert.deepEqual(withBegin.notes,[]);
const classOnly=buildInsertion('columns',{},colContext({text:noBegin,entryText:noBegin}));
assert.equal(classOnly.additionalEdits.length,1);
assert.equal(classOnly.additionalEdits[0].path,'main.tex');
assert.equal(classOnly.additionalEdits[0].from,noBegin.indexOf('\n')+1);
assert.equal(classOnly.additionalEdits[0].insert,'\\usepackage{multicol}\n');
assert.deepEqual(classOnly.notes,[]);
assert.match(classOnly.text,/\\begin\{multicols\}/);
const ownPreamble='\\documentclass{report}\n\\begin{document}\n\nMain.\n\\end{document}';
const currentFirst=buildInsertion('columns',{},colContext({path:'chapter.tex',text:latex,entryPath:'main.tex',entryText:ownPreamble}));
assert.equal(currentFirst.additionalEdits[0].path,'chapter.tex');
assert.equal(currentFirst.additionalEdits[0].from,latex.indexOf('\\begin{document}'));
assert.deepEqual(currentFirst.notes,[]);
const thesis='\\documentclass{book}\n\\begin{document}\n\\input{chapters/intro}\n\\end{document}';
const includer=buildInsertion('columns',{},colContext({path:'chapters/intro.tex',text:'Plain intro text.',entryPath:'thesis.tex',entryText:thesis,files:[{path:'thesis.tex',text:thesis}]}));
assert.equal(includer.additionalEdits[0].path,'thesis.tex');
assert.equal(includer.additionalEdits[0].from,thesis.indexOf('\\begin{document}'));
assert.deepEqual(includer.notes,[]);
const loadedInRoot=buildInsertion('columns',{},colContext({path:'chapters/intro.tex',text:'Plain intro text.',entryPath:'thesis.tex',entryText:thesis.replace('\\begin{document}','\\usepackage{multicol}\n\\begin{document}'),files:[]}));
assert.deepEqual(loadedInRoot.additionalEdits,[]);
assert.deepEqual(loadedInRoot.notes,[]);
const rootFigure=buildInsertion('figure',{src:'chapters/fig/plot.png',caption:'Plot'},colContext({path:'chapters/intro.tex',text:'Plain intro text.',entryPath:'thesis.tex',entryText:thesis,files:[{path:'thesis.tex',text:thesis}]}));
assert.match(rootFigure.text,/includegraphics[^\n]*\{chapters\/fig\/plot\.png\}/);
const fallback=buildInsertion('columns',{},colContext({path:'chapters/intro.tex',text:'Plain intro text.',entryPath:'main.tex',entryText:ownPreamble,files:[]}));
assert.equal(fallback.additionalEdits[0].path,'main.tex');
assert.equal(fallback.additionalEdits[0].from,ownPreamble.indexOf('\\begin{document}'));
assert.deepEqual(fallback.notes,[]);
const noAnchor=buildInsertion('columns',{},colContext({text:bareText,entryText:bareText}));
assert.deepEqual(noAnchor.additionalEdits,[]);
assert.deepEqual(noAnchor.notes,['Add \\usepackage{multicol} to the preamble.']);
assert.match(noAnchor.text,/\\begin\{multicols\}/);
const theoremNoAnchor=buildInsertion('theorem',{},colContext({text:bareText,entryText:bareText}));
assert.match(theoremNoAnchor.text,/\\begin\{theorem\}/);
assert.deepEqual(theoremNoAnchor.additionalEdits,[]);
assert.ok(theoremNoAnchor.notes.some(note=>note.includes('amsthm')));
assert.ok(theoremNoAnchor.notes.some(note=>note.includes('\\newtheorem')));
// Org: the same commands in Org markup. The file has a bibliography next to it.
{
  const orgContext = (text = '* Intro\n') => ({format:'org',path:'main.org',text,entryText:text,selection:{from:text.length,to:text.length,text:''},files:[{path:'refs.bib',text:'@article{smith2020,title={Rivers}}'}]});
  const withSelection = text => ({...orgContext(), selection:{from:8,to:8,text}});
  const org = orgContext();

  assert.equal(buildInsertion('heading',{title:'Plain',level:1},org).text.trim(), '* Plain');
  assert.match(buildInsertion('heading',{title:'Results',level:2,label:'sec-results'},org).text, /\*\* Results\n:PROPERTIES:\n:CUSTOM_ID: sec-results\n:END:/);
  assert.equal(buildInsertion('link',{url:'https://example.org',title:'Docs'},org).text, '[[https://example.org][Docs]]');
  assert.equal(
    buildInsertion('figure',{src:'plot.png',caption:'Growth',label:'fig-growth',width:'80%'},org).text.trim(),
    '#+CAPTION: Growth\n#+NAME: fig-growth\n#+ATTR_LATEX: :width 0.8\\linewidth\n#+ATTR_HTML: :width 80%\n[[file:plot.png]]',
  );
  assert.equal(
    buildInsertion('table',{rows:2,columns:2,caption:'Results',label:'tbl-results'},org).text.trim(),
    '#+CAPTION: Results\n#+NAME: tbl-results\n| Header 1 | Header 2 |\n|---+---|\n| Cell 2,1 | Cell 2,2 |',
  );
  const citation = buildInsertion('citation',{keys:['smith2020','jones2021']},org);
  assert.equal(citation.text, '[cite:@smith2020;@jones2021]');
  assert.equal(citation.additionalEdits[0].insert, '#+bibliography: refs.bib\n', 'the one .bib file is named in the file');
  assert.equal(buildInsertion('citation',{keys:['smith2020'],style:'narrative',locator:'p. 3'},org).text, '[cite/t:@smith2020 p. 3]');
  assert.equal(buildInsertion('bibliography',{file:'refs.bib'},org).text.trim(), '* References\n#+print_bibliography:');

  // Cross references: a custom ID, a heading by title, a dedicated target, and a #+NAME label.
  const targets = orgContext('* Intro\n:PROPERTIES:\n:CUSTOM_ID: sec-intro\n:END:\n* Methods\n<<spot>>\n#+NAME: tbl-a\n');
  assert.equal(buildInsertion('cross-reference',{target:'sec-intro'},targets).text, '[[#sec-intro]]');
  assert.equal(buildInsertion('cross-reference',{target:'Methods'},targets).text, '[[*Methods]]');
  assert.equal(buildInsertion('cross-reference',{target:'spot'},targets).text, '[[spot]]');
  assert.equal(buildInsertion('cross-reference',{target:'tbl-a'},targets).text, '[[tbl-a]]');
  assert.equal(buildInsertion('label',{label:'spot-two'},org).text, '<<spot-two>>');

  assert.equal(buildInsertion('inline-math',{},org).text, '\\(x = y\\)');
  assert.ok(buildInsertion('display-math',{},org).text.includes('\\[\nx = y\n\\]'));
  assert.equal(buildInsertion('footnote',{},org).text, '[fn::Note.]');
  assert.equal(buildInsertion('bulleted-list',{},withSelection('one\ntwo')).text.trim(), '- one\n- two');
  assert.equal(buildInsertion('numbered-list',{},withSelection('one\ntwo')).text.trim(), '1. one\n2. two');
  assert.equal(buildInsertion('description-list',{},withSelection('term')).text.trim(), '- term :: Description.');
  assert.equal(buildInsertion('quote',{},withSelection('Said.')).text.trim(), '#+BEGIN_QUOTE\nSaid.\n#+END_QUOTE');
  assert.equal(buildInsertion('code-block',{language:'python'},withSelection('x = 1')).text.trim(), '#+BEGIN_SRC python\nx = 1\n#+END_SRC');
  assert.equal(buildInsertion('horizontal-rule',{},org).text.trim(), '-----');
  assert.equal(buildInsertion('theorem',{title:'Result',label:'thm-result'},org).text.trim(), '#+NAME: thm-result\n#+BEGIN_theorem\n*Theorem (Result).* Content.\n#+END_theorem');
  assert.equal(buildInsertion('toc',{},org).text.trim(), '#+TOC: headlines 2');

  // Availability: custom environments stay off for Org, as they do for Markdown.
  assert.equal(insertionAvailability('heading', org).enabled, true);
  assert.equal(isBibliographyPath('refs.bib', 'org'), true);
  assert.equal(isBibliographyPath('refs.json', 'org'), true);
  assert.equal(isBibliographyPath('refs.yml', 'org'), false, 'Org Insert must not offer YAML bibliography files');
  assert.equal(insertionAvailability('custom-environment', org).enabled, false);
  assert.equal(insertionAvailability('cross-reference', orgContext('Just prose.\n')).enabled, false, 'no target to point at yet');
  const inBlock = orgContext('#+BEGIN_SRC python\nx = 1\n');
  assert.equal(insertSyntaxContext(inBlock), 'code');
  assert.equal(insertionAvailability('table', inBlock).enabled, false);
  assert.equal(insertSyntaxContext({...orgContext('# a comment'), selection:{from:11,to:11,text:''}}), 'comment');

  // Source blocks hold no headlines or labels that a cross reference could use.
  assert.deepEqual(
    gatherInsertTargets({format:'org',path:'main.org',text:'* Intro\n:PROPERTIES:\n:CUSTOM_ID: sec-intro\n:END:\n* Methods\n#+BEGIN_SRC org\n* not a heading\n#+END_SRC\n'}).map(t=>t.id),
    ['sec-intro','Methods'],
  );
}

console.log('insert: all format adapters, nondefault options, dependencies, validation, syntax contexts and target discovery passed');

// A chapter cites through the bibliography its entry file or _quarto.yml declares, even with several bibliography files.
{
  const two=[{path:'a.bib',text:'@article{a,title={A}}'},{path:'b.bib',text:'@article{b,title={B}}'}];
  const chapter=(format,files,entryText='# Home\n')=>({format,path:format==='quarto'?'ch.qmd':'ch.md',text:'# Chapter\n',entryPath:format==='quarto'?'index.qmd':'index.md',entryText,selection:{from:10,to:10,text:''},files,bibliography:[{key:'a'}]});
  const entry='---\nbibliography: a.bib\n---\n\n# Home\n';
  for(const format of ['markdown','quarto']){
    const viaEntry=buildInsertion('citation',{keys:['a']},chapter(format,two,entry));
    assert.ok(!viaEntry.additionalEdits?.length,'entry declaration: no metadata added');
    assert.throws(()=>buildInsertion('citation',{keys:['a']},chapter(format,two)),/bibliograph/i);
    const one=buildInsertion('citation',{keys:['a']},chapter(format,[two[0]]));
    assert.match(JSON.stringify(one.additionalEdits),/bibliography/);
  }
  const viaQuarto=buildInsertion('citation',{keys:['a']},chapter('quarto',[...two,{path:'_quarto.yml',text:'bibliography: a.bib\n'}]));
  assert.ok(!viaQuarto.additionalEdits?.length,'_quarto.yml declaration: no metadata added');
}
