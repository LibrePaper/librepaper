// Real Skeleton controls and CodeMirror edits committed to a shared document,
// changing the document while the insertion dialog owns keyboard focus.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { contentType, loroAlias } from "../helpers/loro.mjs";
import { compilerVisualHarness } from "../helpers/compiler-visual.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-insert-browser-"));
const output = join(temporary, "build");
const compilerVisual = compilerVisualHarness(join(root, ".."), ["markdown", "citations"]);
const imp = (path) => JSON.stringify(join(root, path));
const entry = join(temporary, "entry.js");
writeFileSync(entry, `
import { tick } from ${imp("node_modules/svelte/src/index-client.js")};
import { createClassComponent } from ${imp("node_modules/svelte/src/legacy/legacy-client.js")};
import { EditorView } from ${imp("node_modules/@codemirror/view/dist/index.js")};
import { Compartment, EditorSelection, EditorState, StateEffect } from ${imp("node_modules/@codemirror/state/dist/index.js")};
import { undo as loroUndo } from ${imp("vendor/loro-codemirror/undo.ts")};
import Editor from ${imp("src/components/Editor.svelte")};
import InsertMenu from ${imp("src/components/InsertMenu.svelte")};
import { join as joinSession } from ${imp("src/lib/collab.js")};
import { projectDirectory } from ${imp("src/lib/projection.js")};
import { LoroDoc, LoroText } from "loro-crdt";
// A change from somebody else, arriving the way one actually does: made on
// another document and imported. Editing this browser's own document is a
// local change, which the binding rightly ignores -- the old library let a
// local transaction be labelled "remote", and Loro has no such pretence.
const fromAPeer = (target, edit) => {
  const peer = new LoroDoc();
  peer.import(target.export({ mode: "update" }));
  edit(peer);
  peer.commit();
  target.import(peer.export({ mode: "update", from: target.oplogVersion() }));
};
window.paletteRequests=[];window.testErrors=[];addEventListener("error",e=>window.testErrors.push(e.message));addEventListener("unhandledrejection",e=>window.testErrors.push(String(e.reason)));
const session = joinSession({send: () => {}, mayEdit: true});
const entries = [{key:'smith2020',authors:['Jane Smith'],title:'A Study of Rivers',year:'2020'}, {key:'jones2021',authors:['Alice Jones'],title:'Mountains',year:'2021'}];
let component, menu, file;
window.setupInsert = async (format, source = null) => {
  menu?.$destroy(); component?.$destroy();
  source ??= format === 'latex' ? ${JSON.stringify('\\documentclass{article}\n\\begin{document}\nBefore AFTER\n\\end{document}')} : 'Before AFTER';
  const extension = {latex:'tex',typst:'typ',markdown:'md',quarto:'qmd'}[format];
  file = session.addText('paper-' + Date.now() + '.' + extension, source);
  component = createClassComponent({component:Editor,target:document.getElementById('editor'),props:{session,format,file,me:{who:'me',author:'Me'},analyze:async()=>({entries,diagnostics:[]})}});
  await tick();
  menu = createClassComponent({component:InsertMenu,target:document.getElementById('menu'),props:{
    getContext:()=>({...component.getInsertContext(),bibliography:entries,files:[{path:'refs.bib',text:'@article{smith2020,title={Rivers},author={Smith, Jane},year={2020}}'},{path:'images/river.png',url:'data:image/png;base64,preview'}]}),
    oninsert:(result,context)=>{ const ok=component.applyInsertResult(result,context); if(!ok) throw Error('Insertion target changed'); return ok; },
    ...(window.extraMenuProps||{}),onupload:async()=> 'images/upload.png',onpalette:id=>window.paletteRequests.push(id),onfocus:()=>component.focus(),oncancel:context=>component.releaseInsertContext(context)
  }});
  await tick();
};
const view=()=>EditorView.findFromDOM(document.querySelector('.cm-editor'));
window.visualSource=()=>document.querySelector('.pm-paper').visualEditor.getSource();
window.waitVisual=async(required='', absent='')=>{
  const deadline=performance.now()+10000;
  while(performance.now()<deadline) {
    const pane=document.querySelector('.pm-paper .compiler-visual[aria-readonly="false"]');
    if(pane && component.editAvailability().find &&
       pane.textContent.includes(required) && (!absent || !pane.textContent.includes(absent))) return;
    await new Promise(requestAnimationFrame);
  }
  throw Error("Visual did not reconcile for " + required);
};
window.insertState=()=>({text:view().state.doc.toString(),selection:view().state.sliceDoc(view().state.selection.main.from,view().state.selection.main.to),focused:view().hasFocus});
window.selectInsert=(from,to=from)=>{view().dispatch({selection:{anchor:from,head:to}});view().focus();};
window.selectionSnapshotCheck=()=>{view().dispatch({selection:EditorSelection.create([EditorSelection.range(9,3),EditorSelection.range(14,12)],1)});const selected=component.activeSelection();return {direction:selected.direction,primary:selected.primary,ranges:selected.ranges.map(({anchor,head})=>[anchor,head])};};
window.remoteInsert=async()=>{ fromAPeer(session.doc, (peer)=>peer.getMap("files").get(file).insert(0,'REMOTE ')); await tick(); };
window.undoInsert=()=>loroUndo(view());
window.snippetInsert=()=>component.applyInsertResult({text:"\\\\frac{#{1:a}}{#{2:b}}",snippet:true,additionalEdits:[]},component.getInsertContext());
window.dispatchTab=()=>view().contentDOM.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab",bubbles:true}));
window.targetChecks=async()=>{
  const context=component.getInsertContext();
  const another=session.addText('other.md','Other document');
  component.$set({file:another});await tick();
  const switched=component.applyInsertResult({text:'BAD'},context);
  component.$set({file});await tick();
  const remountContext=component.getInsertContext();
  component.$set({file:another});await tick();component.$set({file});await tick();
  const staleRemount=component.applyInsertResult({text:'STALE'},remountContext);
  component.$set({file:another});await tick();component.$set({file});await tick();
  component.$set({editable:false});await tick();
  const readonly=component.applyInsertResult({text:'BAD'},context);
  component.$set({editable:true});await tick();
  return {switched,readonly,staleRemount};
};
window.atomicSetupCheck=async()=>{
  const main=session.addText('setup-main.tex','\\\\documentclass{article}\\n\\\\begin{document}\\n\\\\input{chapter}\\n\\\\end{document}');
  const chapter=session.addText('chapter.tex','BEFORE AFTER');
  component.$set({file:chapter,format:'latex',entry:'setup-main.tex'});await tick();
  view().dispatch({selection:{anchor:7}});
  const c=component.getInsertContext();const oldMain=session.textOf(main).toString();
  const at=oldMain.indexOf('\\\\begin{document}');
  const ok=component.applyInsertResult({text:'INSERTED ',selection:{anchor:0,head:8},additionalEdits:[{path:'setup-main.tex',from:at,to:at,insert:'\\\\usepackage{graphicx}\\n'}]},c);
  const applied=ok&&session.textOf(chapter).toString()==='BEFORE INSERTED AFTER'&&session.textOf(main).toString().includes('graphicx');
  window.undoInsert();await tick();
  const undone=session.textOf(chapter).toString()==='BEFORE AFTER'&&session.textOf(main).toString()===oldMain;
  view().dispatch({selection:{anchor:0,head:6}});const selectionContext=component.getInsertContext();
  fromAPeer(session.doc, (peer)=>peer.getMap("files").get(chapter).insert(3,'PEER')); await tick();
  const conflict=component.applyInsertResult({text:'BAD'},selectionContext);
  return {applied,undone,conflict,text:session.textOf(chapter).toString()};
};
window.refusedSourceInsertCheck=async(useSnippet)=>{
  await setupInsert('latex','Before AFTER');
  const notesPath=useSnippet ? 'refused-snippet-insert.tex' : 'refused-source-insert.tex';
  const notes=session.addText(notesPath,'Notes OLD end');
  window.selectInsert(7);
  const filter=new Compartment();
  view().dispatch({effects:StateEffect.appendConfig.of(filter.of(EditorState.changeFilter.of(() => false)))});
  const context=component.getInsertContext();
  const result={text:useSnippet ? '#{1:INSERTED} ' : 'INSERTED ',snippet:useSnippet,additionalEdits:[{path:notesPath,from:6,to:9,insert:'NEW'}]};
  const sources=()=>[view().state.doc.toString(),session.textOf(file).toString(),session.textOf(notes).toString()];
  const refused=component.applyInsertResult(result,context);
  await tick();
  const afterRefusal=sources();
  view().dispatch({effects:filter.reconfigure([])});
  const retried=component.applyInsertResult(result,context);
  await tick();
  const afterRetry=sources();
  window.undoInsert();
  await tick();
  return {refused,afterRefusal,retried,afterRetry,afterUndo:sources()};
};
window.partiallyWrittenInsertCheck = async () => {
  await setupInsert('markdown', 'Before AFTER');
  const path = 'partial-insert-notes.md';
  const notes = session.addText(path, 'Notes OLD end');
  const sources = () => [view().state.doc.toString(), session.textOf(file).toString(), session.textOf(notes).toString()];
  window.selectInsert(7);
  const context = component.getInsertContext();
  const result = {
    text: 'INSERTED ',
    additionalEdits: [{ path, from: 6, to: 9, insert: 'NEW' }],
  };
  const originalPathOf = session.pathOf;
  let secondaryRefused = false;
  // Let the secondary plan pass preflight, then withdraw its path as soon as
  // the native Source transaction has written to Loro.
  session.pathOf = function (id) {
    if (id === notes && session.textOf(file).toString() === 'Before INSERTED AFTER') {
      secondaryRefused = true;
      return '';
    }
    return originalPathOf.call(this, id);
  };
  let failure;
  try {
    component.applyInsertResult(result, context);
  } catch (error) {
    failure = error.message;
  } finally {
    session.pathOf = originalPathOf;
  }
  await tick();
  const afterFailure = sources();
  window.undoInsert();
  await tick();
  const afterUndo = sources();
  window.selectInsert(7);
  const retry = component.applyInsertResult(result, context);
  const afterRetry = sources();
  const fresh = !retry && component.applyInsertResult(result, component.getInsertContext());
  return { failure, secondaryRefused, afterFailure, afterUndo, retry, afterRetry, fresh, afterFresh: sources() };
};
window.filteredSourceReplaceCheck = async () => {
  await setupInsert('markdown', 'Before AFTER');
  const filter = new Compartment();
  view().dispatch({ effects: StateEffect.appendConfig.of(filter.of(EditorState.changeFilter.of(() => false))) });
  const edits = [{ from: 0, to: 6, insert: 'Earlier' }];
  const refused = component.replaceOutcome(file, edits);
  const afterRefusal = session.textOf(file).toString();
  view().dispatch({ effects: filter.reconfigure([]) });
  const applied = component.replaceOutcome(file, edits);
  const afterRetry = session.textOf(file).toString();
  view().dispatch({ effects: filter.reconfigure(EditorState.changeFilter.of(() => [0, 7])) });
  const partial = component.replaceOutcome(file, [
    { from: 0, to: 7, insert: 'Before' }, { from: 8, to: 13, insert: 'LATER' },
  ]);
  return { refused, afterRefusal, applied, afterRetry, partial, afterPartial: session.textOf(file).toString() };
};
window.trackedMultiFileInsertCheck=async()=>{
  await setupInsert('latex','\\\\documentclass{article}\\n\\\\begin{document}\\nMain source\\n\\\\end{document}');
  const main=file;
  const chapter=session.addText('chapter.tex','Before AFTER');
  component.$set({file:chapter,format:'latex',entry:session.list().find(item=>item.id===main).path});await tick();await tick();
  const collisionPath='insert-regression-'+Date.now()+'-'+Math.random().toString(36).slice(2)+'.tex';
  const pairA=session.addText(collisionPath,'COLLISION A');
  const pairB=session.addText(collisionPath,'COLLISION B');
  const projected=projectDirectory(session.doc,null);
  const moved=[...projected.files].find(([path,entry])=>path!==collisionPath&&[pairA,pairB].includes(entry.id));
  const path=moved?.[0];
  const targetId=moved?.[1].id;
  const targetBefore=projected.texts.get(path);
  component.startTracking();await tick();
  view().dispatch({selection:{anchor:7}});
  const context=component.getInsertContext();
  const mainBefore=session.textOf(main).toString();
  const pairABefore=session.textOf(pairA).toString();
  const pairBBefore=session.textOf(pairB).toString();
  const ok=component.applyInsertResult({text:'TRACKED ',additionalEdits:[{path:'paper-'+Date.now()+'.tex',from:0,to:0,insert:'SETUP '}]},context);
  const refusedUnchanged=session.textOf(main).toString()===mainBefore&&session.textOf(pairA).toString()===pairABefore&&session.textOf(pairB).toString()===pairBBefore&&session.textOf(chapter).toString()==='Before AFTER';
  // The requested main edit uses a path that is not in the tree and must be
  // refused atomically; retry with the projected suffix for the designated
  // collision member, chosen by its stable text ID.
  const retry=Boolean(path)&&component.applyInsertResult({text:'TRACKED ',additionalEdits:[{path,from:0,to:0,insert:'% tracked\\n'}]},context);
  const branch=component.getInsertContext();
  const projectedEdit=branch.files.find(file=>file.path===path)?.text==='% tracked\\n'+targetBefore;
  component.releaseInsertContext(branch);
  const entries=[...session.doc.getMap('changes').values()];
  const changeFiles=[...new Set(entries.map(entry=>(typeof entry.get === "function" ? entry.get("file") : entry.file)))].sort();
  const expectedFiles=[chapter,targetId].sort();
  const shown=view().state.doc.toString();
  component.stopTracking();await tick();
  return {ok,retry,projectedEdit,refusedUnchanged,changeFiles,expectedFiles,shown,targetId,path};
};
window.fileIdentityCheck=async()=>{
  await setupInsert('markdown','Before AFTER');
  const notes=session.addText('notes.md','NOTES');
  view().dispatch({selection:{anchor:7}});
  const context=component.getInsertContext();
  // While the dialog is open, the path moves to a new file with the same text, so the captured snapshot still matches and only the file's identity tells them apart.
  session.relocate([{id:notes,kind:'text',path:'notes.md'}],'moved.md',{text_extensions:['.md']},true);
  const replaced=session.addText('notes.md','NOTES');
  const ok=component.applyInsertResult({text:'TRACKED ',additionalEdits:[{path:'notes.md',from:0,to:0,insert:'SETUP '}]},context);
  return {ok,active:session.textOf(file).toString(),old:session.textOf(notes).toString(),replaced:session.textOf(replaced).toString()};
};
window.splitSurrogateInsertCheck = async () => {
  await setupInsert('markdown', 'Before AFTER');
  const path = 'insert-surrogate.md';
  const auxiliary = session.addText(path, 'A😀B');
  view().dispatch({ selection: { anchor: 7 } });
  const context = component.getInsertContext();
  const ok = component.applyInsertResult({
    text: 'BAD ',
    additionalEdits: [{ path, from: 2, to: 2, insert: 'BAD' }],
  }, context);
  component.releaseInsertContext(context);
  return { ok, editor: view().state.doc.toString(), active: session.textOf(file).toString(), auxiliary: session.textOf(auxiliary).toString() };
};
window.splitActiveSurrogateInsertCheck = async () => {
  await setupInsert('markdown', 'A😀B');
  view().dispatch({ selection: { anchor: 4 } });
  const context = component.getInsertContext();
  const ok = component.applyInsertResult({
    text: 'BAD',
    additionalEdits: [{ from: 2, to: 2, insert: 'BAD' }],
  }, context);
  component.releaseInsertContext(context);
  return { ok, editor: view().state.doc.toString(), active: session.textOf(file).toString() };
};
window.sourceBibliographyContainerCheck = async () => {
  const path = 'container-check.bib';
  const source = ${JSON.stringify('---\nbibliography: container-check.bib\n---\n\nBefore AFTER')};
  await setupInsert('markdown', source);
  const bibliography = session.addText(path, '@article{existing,title={Existing}}');
  const original = session.textOf(bibliography).toString();
  const position = source.indexOf('AFTER');
  selectInsert(position);
  const stale = component.getInsertContext();
  if (!stale?.targetId) throw new Error("Expected an active Source Insert target before replacement");
  view().contentDOM.blur();
  const replacement = source.replace('AFTER', 'REPLACED');
  fromAPeer(session.doc, peer => {
    const text = peer.getMap('files').setContainer(file, new LoroText());
    text.insert(0, replacement);
  });
  const insertedWhileStale = component.applyInsertResult({ text: 'BAD' }, stale);
  // Invoke import before the editor can rebind to the replacement container.
  let refused = false;
  try {
    await component.importDoiEntries([{ doi: '10.1234/example', key: 'example', bibtex: '@article{example,title={Example}}' }], path);
  } catch (error) {
    refused = error.message === 'This file changed or was removed. Select it again.';
  }
  await tick();
  const rebound = view().state.doc.toString() === replacement;
  const focused = view().hasFocus;
  selectInsert(position);
  const insertedAfterRebind = component.applyInsertResult({ text: 'BAD' }, stale);
  return { refused, untouched: session.textOf(bibliography).toString() === original,
    insertedWhileStale, rebound, focused, insertedAfterRebind };
};
window.sourceContainerText = () => session.textOf(file).toString();
let sourceTarget;
window.switchToVisual=async()=>{
  selectInsert(0,5);
  sourceTarget=component.getInsertContext();
  if (!sourceTarget?.targetId) throw new Error("Expected a Source Insert target before switching surfaces");
  component.$set({visual:true});
  await waitVisual();
};
window.visualInsertCheck=async()=>{
  const stale=component.applyInsertResult({text:'WRONG'},sourceTarget);
  const from=visualSource().indexOf('target');
  component.selectIn(file,from,from+6);
  await tick();
  const context=component.getInsertContext();
  const captured=context?.selection;
  const ok=Boolean(context)&&component.applyInsertResult({text:'INSERT'},context);
  await tick();
  return {captured,ok,stale,text:session.textOf(file).toString()};
};
window.sourceBatchAfterVisualCheck = async (keys) => {
  await setupInsert('markdown', 'Before AFTER');
  const path = 'source-batch-after-visual-' + keys + '.md';
  const notes = session.addText(path, 'Notes OLD end');
  const sources = () => [session.textOf(file).toString(), session.textOf(notes).toString()];
  view().dispatch({ changes: { from: view().state.doc.length, insert: ' prior' } });

  component.$set({ visual: true });
  await waitVisual();
  const deadline = performance.now() + 5000;
  while (!document.querySelector('.ProseMirror') && performance.now() < deadline) await new Promise(requestAnimationFrame);
  if (!document.querySelector('.ProseMirror')) throw new Error('Visual mode did not mount');
  component.$set({ visual: false, keys });
  await tick();
  if (keys === 'vim') {
    const vimDeadline = performance.now() + 5000;
    const vimReady = () => document.querySelector('.cm-editor') && view().cm?.state.vim;
    while (!vimReady() && performance.now() < vimDeadline) await new Promise(requestAnimationFrame);
    if (!vimReady()) throw new Error('Source Vim mode did not mount');
  }

  const end = view().state.doc.length;
  view().dispatch({ selection: { anchor: end } });
  const context = component.getInsertContext();
  const applied = component.applyInsertResult({
    text: 'X\\r\\n',
    additionalEdits: [
      { path: context.path, from: 0, to: 0, insert: 'Header\\r\\n' },
      { path, from: 6, to: 9, insert: 'NEW' },
      { path, from: 6, to: 6, insert: 'Also ' },
    ],
  }, context, { focus: false });
  const afterInsert = sources();
  const caret = view().state.selection.main.head;
  view().dispatch({ changes: { from: caret, insert: '!' }, userEvent: 'input.type' });
  const afterTyping = sources();
  await component.editCommand('undo');
  await tick();
  const afterTypingUndo = sources();
  await component.editCommand('undo');
  await tick();
  return { applied, afterInsert, caret, afterTyping, afterTypingUndo, afterUndo: sources() };
};
window.insertSetupOverlapCheck = async (surface) => {
  const path = surface + '-insert-overlap.md';
  const notes = session.addText(path, 'Notes OLD end');
  const sources = () => [session.textOf(file).toString(), session.textOf(notes).toString()];
  component.selectIn(file, 6, 12);
  await tick();
  const context = component.getInsertContext();
  const result = {
    text: 'INSERT',
    selection: { anchor: 1, head: 4 },
    additionalEdits: [
      { path, from: 6, to: 9, insert: 'NEW\\r\\n' },
      { path: context.path, from: 6, to: 6, insert: 'before ' },
      { path: context.path, from: 0, to: 5, insert: 'Start' },
    ],
  };
  const refused = component.applyInsertResult({
    ...result,
    additionalEdits: [...result.additionalEdits, { path, from: 7, to: 10, insert: 'BAD' }],
  }, context);
  const afterRefusal = sources();
  const applied = component.applyInsertResult(result, context);
  await tick();
  const { from, to } = component.activeSelection();
  const selected = sources()[0].slice(from, to);
  const reused = component.applyInsertResult(result, context);
  return { refused, afterRefusal, applied, selected, reused, afterInsert: sources() };
};
window.visualMultiFileInsertCheck=async()=>{
  const notesPath = 'visual-insert-notes.md';
  const notes = session.addText(notesPath,'Notes OLD end');
  const sources = () => [session.textOf(file).toString(),session.textOf(notes).toString()];
  const select = word => {
    const from = sources()[0].indexOf(word);
    component.selectIn(file,from,from+word.length);
  };
  select('target');
  await tick();
  const context = component.getInsertContext();
  const result = {
    text:'INSERT',
    selection:{anchor:0,head:6},
    additionalEdits:[
      {path:context.path,from:0,to:5,insert:'Beginning'},
      {path:notesPath,from:6,to:9,insert:'NEW'},
    ],
  };
  const applied = component.applyInsertResult(result,context);
  await tick();
  await waitVisual('INSERT', 'target');
  const afterInsert = sources();
  const mapped = component.activeSelection();
  const selection = mapped && {
    source:afterInsert[0].slice(mapped.from,mapped.to),
    visible:window.getSelection()?.toString(),
  };
  const caret = mapped.to;
  component.selectIn(file,caret,caret);
  const proseMirror = document.querySelector('.pm-paper').visualEditor.view;
  const { from, to } = proseMirror.state.selection;
  const typed = proseMirror.someProp('handleTextInput', handler => handler(proseMirror,from,to,'Z'));
  const afterTyping = sources();
  await component.editCommand('undo');
  await tick();
  await waitVisual("INSERT", "INSERTZ");
  const afterTypingUndo = sources();
  await component.editCommand('undo');
  await tick();
  await waitVisual("target", "INSERT");
  const afterUndo = sources();
  await component.editCommand('redo');
  await tick();
  await waitVisual('INSERT', 'target');
  const afterRedo = sources();

  select('INSERT');
  await tick();
  const stale = component.getInsertContext();
  if (!stale?.targetId) throw new Error("Expected an active Visual Insert target before replacement");
  fromAPeer(session.doc, peer => {
    const text = peer.getMap('files').get(notes);
    text.delete(7,1);
    text.insert(7,'X');
  });
  await tick();
  const snippetRefused = component.applyInsertResult({...result,text:'#{1:BAD}',snippet:true},stale);
  await tick();
  const afterSnippetRefusal = sources();
  const refused = component.applyInsertResult({...result,text:'BAD'},stale);
  await tick();
  const afterRefusal = sources();
  select('INSERT');
  await tick();
  const beforeRoundTrip = component.getInsertContext();
  if (!beforeRoundTrip?.targetId) throw new Error("Expected a fresh Visual Insert target before the peer round trip");
  for (const replacement of ['Y','X']) {
    fromAPeer(session.doc, peer => {
      const text = peer.getMap('files').get(notes);
      text.delete(7,1);
      text.insert(7,replacement);
    });
    await tick();
  }
  const beforeRoundTripRefusal = sources();
  const roundTripRefused = component.applyInsertResult({...result,text:'BAD'},beforeRoundTrip);
  await tick();
  return {applied,afterInsert,selection,typed,afterTyping,afterTypingUndo,afterUndo,afterRedo,
    snippetRefused,afterSnippetRefusal,refused,afterRefusal,
    beforeRoundTripRefusal,roundTripRefused,afterRoundTripRefusal:sources()};
};
window.replaceWhileVisualLoads=async()=>{
  component.$set({visual:true});
  await tick();
  return component.replaceOutcome(file,[{from:0,to:5,insert:'Start'}]).accepted;
};
window.replaceUndoCheck = async (surface) => {
  const notes = session.addText('replace-undo-' + surface + '.md', 'Notes OLD end');
  const snapshots = () => [
    session.textOf(file).toString(),
    session.textOf(notes).toString(),
  ];
  const typeAt = (at, insert) => {
    component.selectIn(file, at, at);
    if (surface === 'visual') {
      const pane = document.querySelector('.pm-paper').visualEditor.view;
      const { from, to } = pane.state.selection;
      pane.someProp('handleTextInput', handler => handler(pane, from, to, insert));
    } else {
      view().dispatch({ changes: { from: at, insert }, userEvent: 'input.type' });
    }
  };
  typeAt(7, ' typed');
  await tick();
  const typed = snapshots();
  const active = component.replaceOutcome(file, [{ from: 0, to: 3, insert: 'NEW' }]);
  const offscreen = component.replaceOutcome(notes, [{ from: 6, to: 9, insert: 'NEW' }]);
  await tick();
  const replaced = snapshots();
  if (surface === 'visual') await waitVisual(replaced[0]);
  typeAt(replaced[0].length, '!');
  await tick();
  const typedAfterReplace = snapshots();
  const undone = [];
  for (let step = 0; step < 4; step++) {
    await component.editCommand('undo');
    await tick();
    if (surface === 'visual') await waitVisual();
    undone.push(snapshots());
  }
  return { typed, active, offscreen, replaced, typedAfterReplace, undone };
};
window.visualReplaceInCheck=async()=>{
  const notes = session.addText('visual-replace-notes.md','Notes OLD end');
  const snapshot = () => [
    session.textOf(file).toString(),
    session.textOf(notes).toString(),
    document.querySelector('.ProseMirror').textContent,
  ];
  const active = component.replaceOutcome(file,[
    {from:15,to:21,insert:'NEW'},
    {from:0,to:5,insert:'Start'},
  ]).accepted;
  await tick();
  await waitVisual('Start bold NEW omega');
  const afterActive = snapshot();
  const offscreen = component.replaceOutcome(notes,[{from:6,to:9,insert:'NEW'}]).accepted;
  await tick();
  const afterOffscreen = snapshot();
  const badActive = component.replaceOutcome(file,[
    {from:0,to:5,insert:'BAD'},
    {from:4,to:7,insert:'BAD'},
  ]).accepted;
  const badOffscreen = component.replaceOutcome(notes,[
    {from:0,to:5,insert:'BAD'},
    {from:10,to:99,insert:'BAD'},
  ]).accepted;
  await tick();
  const afterRefusal = snapshot();
  await component.editCommand('undo');
  await tick();
  const afterOffscreenUndo = snapshot();
  await component.editCommand('undo');
  await tick();
  await waitVisual('Alpha bold target omega');
  const afterActiveUndo = snapshot();
  await component.editCommand('redo');
  await tick();
  await waitVisual('Start bold NEW omega');
  const afterActiveRedo = snapshot();
  await component.editCommand('redo');
  await tick();
  const afterOffscreenRedo = snapshot();
  const previousPane = document.querySelector('.ProseMirror');
  fromAPeer(session.doc, peer => {
    const text = peer.getMap('files').setContainer(file,new LoroText());
    text.insert(0,afterOffscreenRedo[0]);
  });
  const replacedContainer = component.replaceOutcome(file,[{from:0,to:5,insert:'BAD'}]).accepted;
  await tick();
  const replacementReady = () => {
    const paper = document.querySelector('.pm-paper');
    const pane = paper?.querySelector('.ProseMirror');
    return pane && pane !== previousPane && paper.visualEditor?.view?.dom === pane;
  };
  const deadline = performance.now() + 5000;
  while (!replacementReady() && performance.now() < deadline) await new Promise(requestAnimationFrame);
  if (!replacementReady()) throw new Error("Expected the replacement Visual pane to be ready");
  await waitVisual('Start bold NEW omega');
  return {active,offscreen,badActive,badOffscreen,afterActive,afterOffscreen,afterRefusal,
    afterOffscreenUndo,afterActiveUndo,afterActiveRedo,afterOffscreenRedo,
    replacedContainer,afterContainerRefusal:snapshot()};
};
window.visualSnippetInsertCheck=async()=>{
  const notesPath = 'visual-snippet-notes.md';
  const notes = session.addText(notesPath,'Notes OLD end');
  const sources = () => [session.textOf(file).toString(),session.textOf(notes).toString()];
  const target = sources()[0].indexOf('target');
  component.selectIn(file,target,target+6);
  await tick();
  const context = component.getInsertContext();
  const applied = component.applyInsertResult({
    text:'before #{1:first} then #{2:second}',
    snippet:true,
    additionalEdits:[
      {path:context.path,from:0,to:5,insert:'Beginning'},
      {path:notesPath,from:6,to:9,insert:'NEW'},
    ],
  },context);
  await tick();
  await waitVisual('before first then second');
  const afterInsert = sources();
  const { from, to } = component.activeSelection();
  const selection = {from,to,visible:window.getSelection()?.toString()};
  component.selectIn(file,from+1,from+1);
  await tick();
  component.$set({visual:false});
  await tick();
  const { anchor, head } = view().state.selection.main;
  const sourceCaret = [anchor,head];
  window.dispatchTab();
  const nextField = window.insertState().selection;
  component.$set({visual:true});
  await waitVisual();
  const deadline = performance.now() + 5000;
  while (!component.activeSelection() && performance.now() < deadline) await new Promise(requestAnimationFrame);
  await component.editCommand('undo');
  await tick();
  await waitVisual('Alpha target omega');
  const afterUndo = sources();
  await component.editCommand('redo');
  await tick();
  return {applied,afterInsert,selection,sourceCaret,nextField,afterUndo,afterRedo:sources()};
};
window.visualEditMenuCheck=async()=>{
  const annotations = [];
  component.$set({annotating:true,onannotate:(verb,selection)=>annotations.push({verb,...selection})});
  await tick();
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  let copied;
  const clipboard = {
    writeText: async text => { copied = text; },
    readText: async () => 'PASTE',
    read: async () => [{types:['text/plain','text/html'], getType: async type => new Blob([type === 'text/html' ? '<strong>PASTE</strong>' : 'PASTE'])}],
  };
  Object.defineProperty(navigator, 'clipboard', {configurable:true,value:clipboard});
  const text = () => session.textOf(file).toString();
  const select = word => {
    const from = text().indexOf(word);
    component.selectIn(file,from,from+word.length);
  };
  try {
    component.selectIn(file,6,6);
    const atCaret = component.editAvailability();
    select('target');
    const onSelection = component.editAvailability();
    await component.editCommand('copy');
    const copy = copied;
    await component.editCommand('comment');
    await component.editCommand('bold');
    const bold = text();
    await waitVisual();
    await component.editCommand('undo');
    const undo = text();
    await waitVisual();
    select('target');
    await component.editCommand('cut');
    const cut = text(), cutCopy = copied;
    await waitVisual();
    await component.editCommand('paste');
    const paste = text();
    await waitVisual("PASTE");
    await component.editCommand('select-all');
    const all = component.activeSelection();
    const parked = document.querySelector('.cm-editor') ? insertState().selection : null;
    const focused = document.activeElement?.matches('.ProseMirror');

    let finishRead;
    clipboard.readText = () => new Promise(resolve => { finishRead = resolve; });
    const pending = component.editCommand('paste-plain').then(() => false, () => true);
    select('omega');
    finishRead?.('STALE');
    const stale = await pending;
    let finishWrite;
    clipboard.writeText = () => new Promise(resolve => { finishWrite = resolve; });
    const pendingCut = component.editCommand('cut').then(() => false, () => true);
    select('Alpha');
    finishWrite?.();
    const staleCut = await pendingCut;
    return {atCaret,onSelection,copy,annotations,bold,undo,cut,cutCopy,paste,
      all:[all?.from,all?.to],parked,focused,stale,staleCut,afterStale:text()};
  } finally {
    if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor);
    else delete navigator.clipboard;
  }
};
window.selectAllRange=async()=>{ await component.editCommand('select-all'); return component.activeSelection(); };
window.insertReady=true;
`);
let server, page;
try {
  await build({configFile:false,root,define:compilerVisual.define,plugins:[svelte()],logLevel:"error",resolve:{alias:loroAlias},build:{outDir:output,emptyOutDir:true,lib:{entry,formats:["es"],fileName:()=>"insert-check.js"}}});
  server=createServer((request,response)=>{
    if (compilerVisual.serve(request,response)) return;
    const pathname = new URL(request.url,"http://localhost").pathname;
    const file=join(output,pathname);
    if(pathname!=="/" && existsSync(file)) {
      response.setHeader("Content-Type",contentType(file));response.end(readFileSync(file));
    } else response.end('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="menu"></div><div id="editor"></div><script type="module" src="/insert-check.js"></script></body></html>');
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  page=await browser("chromium",join(temporary,"profile"),24000+Math.floor(Math.random()*10000));
  await page.navigate(`http://127.0.0.1:${server.address().port}/`);
  await until("Insert test loaded",()=>page.evaluate("window.insertReady"),10000);
  const evaluate=(code)=>page.evaluate(code);
  const click=async(selector)=>{ await until(selector,()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`),5000); await evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerType:"mouse"}));document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"mouse"}));document.querySelector(${JSON.stringify(selector)}).click()`); };
  const menuOpen=()=>evaluate(`document.querySelector('[data-scope="menu"][data-part="trigger"]')?.getAttribute('data-state')==='open'`);
  const openMenu=async()=>{ if(!(await menuOpen())) await click('[data-scope="menu"][data-part="trigger"]'); await until("menu ready",menuOpen,5000); };
  const groupTrigger=(label)=>`[...document.querySelectorAll('[data-scope="menu"][data-part="trigger-item"]')].find(x=>x.textContent.trim()===${JSON.stringify(label)})`;
  const onScreen=(id)=>evaluate(`(()=>{const x=document.querySelector('[data-scope="menu"][data-part="item"][data-value="${id}"]');if(!x)return false;const r=x.getBoundingClientRect();return r.width>0&&r.left>=0&&r.top>=0;})()`);
  // A sub-menu opens from its trigger item. Zag parks an unplaced menu off
  // screen, so an item is clicked only once its box is on screen.
  const chooseIn=async(group,id)=>{ await openMenu(); await until(`${group} trigger`,()=>evaluate(`Boolean(${groupTrigger(group)})`),5000); await evaluate(`(()=>{const t=${groupTrigger(group)};t.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerType:"mouse"}));t.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"mouse"}));t.click();})()`); await until(`${id} on screen`,()=>onScreen(id),5000); await click(`[data-scope="menu"][data-part="item"][data-value="${id}"]`); };
  const choose=async(id)=>{ await openMenu(); const state=await evaluate(`(()=>{const x=document.querySelector('[data-scope="menu"][data-part="item"][data-value=${JSON.stringify(id)}]');return {disabled:x?.getAttribute('data-disabled'),text:x?.textContent}})()`);assert.equal(state.disabled,null,`${id} insertion is enabled: ${state.text}`); await click(`[data-scope="menu"][data-part="item"][data-value="${id}"]`); };
  const dialogTitle=async()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim() || ''`);
  const confirm=async()=>{ await evaluate(`[...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find(x=>x.textContent.trim()==='Insert').click()`); await until("dialog closed",()=>evaluate(`!document.querySelector('[role="dialog"][data-state="open"]')`),5000); };
  const cancel=async()=>{ await evaluate(`[...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find(x=>x.textContent.trim()==='Cancel').click()`); await until("dialog cancelled",()=>evaluate(`!document.querySelector('[role="dialog"][data-state="open"]')`),5000); };
  const field=async(label,value)=>evaluate(`(()=>{const dialog=document.querySelector('[role="dialog"][data-state="open"]');const wanted=${JSON.stringify(label.toLowerCase())};const parent=[...dialog.querySelectorAll('label')].find(x=>x.textContent.trim().toLowerCase().startsWith(wanted));const input=parent?.control || parent?.querySelector('input,select') || [...dialog.querySelectorAll('input,select')].find(x=>x.getAttribute('aria-label')?.toLowerCase().includes(wanted));if(!input)throw Error('Missing field '+${JSON.stringify(label)}+' labels='+[...dialog.querySelectorAll('label')].map(x=>x.textContent.trim()).join('|')+' html='+dialog.innerHTML.slice(0,1000));input.value=${JSON.stringify(String(value))};input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const checkCitation=async(key)=>evaluate(`(()=>{const input=document.querySelector('[role="dialog"][data-state="open"] input[type="checkbox"][value=${JSON.stringify(key)}]');if(!input)throw Error('Missing citation '+${JSON.stringify(key)});input.click();})()`);

  for (const [format,expected] of [["latex",/\\begin\{tabular\}/],["typst",/#table\(/],["markdown",/\|/],["quarto",/\|/]]) {
    await evaluate(`setupInsert(${JSON.stringify(format)})`);
    await evaluate("selectInsert(insertState().text.indexOf('Before') + 7)");
    await choose("table");
    await until("table dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Table'`),5000);
    await field("Rows",2);await field("Columns",2);
    await confirm();
    assert.match((await evaluate("insertState()")).text,expected,format+" generates its own table syntax");
  }
  await evaluate("setupInsert('markdown')");await evaluate("selectInsert(7)");
  await choose("table");await until("dialog visible",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  // The dialog is portalled to <body>: mounted under a navbar with a backdrop filter, a `fixed` dialog would otherwise be confined to the bar. (This harness has no stylesheet, so only the mount point is checked here.)
  assert.equal(await evaluate(`document.querySelector('[role="dialog"][data-state="open"]').closest("#menu") === null`),true,"dialog renders outside the menu mount");
  await evaluate("remoteInsert()");await confirm();
  assert.match((await evaluate("insertState()")).text,/^REMOTE Before [\s\S]*AFTER$/, "dialog inserts at peer-adjusted caret");
  await evaluate("undoInsert()");
  assert.equal((await evaluate("insertState()")).text,"REMOTE Before AFTER","one undo removes insertion and preserves peer edit");
  // Cancellation must release the captured target without mutating source.
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");
  await choose("table");
  await until("cancellable table dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Table'`),5000);
  await cancel();
  assert.equal((await evaluate("insertState()" )).text,"Before AFTER","cancelling an insertion leaves source unchanged");

  // Citation search supports multiple selections and narrative style.
  await evaluate("setupInsert('markdown','---\\nbibliography: refs.bib\\n---\\n\\nBefore AFTER')");await evaluate("selectInsert(insertState().text.indexOf('Before') + 7)");
  await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);assert.equal(await dialogTitle(),"Citation","citation action opens the citation dialog");
  await field("Search bibliography","Rivers");await checkCitation("smith2020");
  await field("Search bibliography","");await checkCitation("jones2021");await field("Citation style","narrative");await confirm();
  assert.match((await evaluate("insertState()")).text,/\[?@smith2020; @jones2021\]?/,"citation inserts both selected references in narrative form");

  // The citation source is remembered, a DOI lookup adds an entry, and storage failures fall back to BibTeX.
  const sourceValue=()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] select.select').value`);
  const sourceOptions=()=>evaluate(`[...document.querySelectorAll('[role="dialog"][data-state="open"] select.select')[0].options].map(o=>o.value)`);
  const doiProps="window.extraMenuProps={ondoilookup:async(t)=>({doi:t.replace(/^https?:\\/\\/doi.org\\//,''),key:'doe2024',bibtex:'@article{doe2024}',title:'A Long Title',authors:['Jane Doe'],year:2024,type:'article'}),ondoiimport:async(e)=>e.map(x=>x.key)}";
  await evaluate("setupInsert('markdown','Before AFTER')");
  await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  assert.deepEqual(await sourceOptions(),["bibtex","zotero"],"the DOI source is hidden without ondoilookup");
  await cancel();
  await evaluate(doiProps);await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");
  await evaluate("localStorage.removeItem('librepaper.insert.citationSource')");
  await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  assert.equal(await sourceValue(),"bibtex","the source starts as BibTeX");
  await evaluate(`(()=>{const s=document.querySelector('[role="dialog"][data-state="open"] select.select');s.value='doi';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until("DOI source",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] input[type="search"]').placeholder.startsWith('10.')`),5000);
  assert.equal(await evaluate("localStorage.getItem('librepaper.insert.citationSource')"),"doi","the chosen source is remembered");
  await evaluate(`(()=>{const i=document.querySelector('[role="dialog"][data-state="open"] input[type="search"]');i.value='10.1000/xyz';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until("DOI row",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"] input[type="checkbox"][value="10.1000/xyz"]:checked'))`),5000);
  await confirm();
  assert.match((await evaluate("insertState()")).text,/@doe2024/,"a DOI lookup and insert cites the key returned by ondoiimport");
  await evaluate("selectInsert(insertState().text.indexOf('Before') + 7)");await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  assert.equal(await sourceValue(),"doi","the remembered source is restored when the dialog opens");
  await cancel();
  // With two candidate .bib files a labelled select picks the target, and the choice is remembered.
  await evaluate("window.extraMenuProps={...window.extraMenuProps,ontargets:()=>({files:['a.bib','b.bib'],declared:false}),ondoiimport:async(e,b)=>{window.__bibArgs=b;return e.map(x=>x.key)}};localStorage.removeItem('librepaper.insert.bibTarget');window.__bibArgs='unset';0");
  await evaluate("setupInsert('markdown','Before AFTER')");
  await evaluate("selectInsert(insertState().text.indexOf('Before') + 7)");await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  const targetSelect=`[...document.querySelectorAll('[role="dialog"][data-state="open"] select.select')].find(s=>[...s.options].some(o=>o.value==='a.bib'))`;
  await until("target select",()=>evaluate(`Boolean(${targetSelect})`),5000);
  assert.equal(await evaluate(`${targetSelect}.value`),"a.bib","the first file is selected by default");
  await evaluate(`(()=>{const s=${targetSelect};s.value='b.bib';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await evaluate(`(()=>{const i=document.querySelector('[role="dialog"][data-state="open"] input[type="search"]');i.value='10.1000/abc';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until("DOI row",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"] input[type="checkbox"][value="10.1000/abc"]:checked'))`),5000);
  await confirm();
  assert.equal(await evaluate("window.__bibArgs"),"b.bib","ondoiimport receives the chosen file");
  await evaluate("selectInsert(insertState().text.indexOf('Before') + 7)");await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  await until("target select",()=>evaluate(`Boolean(${targetSelect})`),5000);
  assert.equal(await evaluate(`${targetSelect}.value`),"b.bib","the chosen file is pre-selected on reopening");
  await cancel();
  await evaluate("window.extraMenuProps={ondoilookup:window.extraMenuProps.ondoilookup,ondoiimport:window.extraMenuProps.ondoiimport};0");
  await evaluate("Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked')},configurable:true});0");
  await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  assert.equal(await sourceValue(),"bibtex","a storage failure falls back to BibTeX");
  await cancel();
  await evaluate("delete window.localStorage;delete window.extraMenuProps");

  // The citation dialog is resizable; other dialogs are not, and a dragged size
  // is remembered for the next citation dialog only. This harness loads no
  // stylesheet, so computed `resize` and width cannot be asserted: only the
  // inline-style behaviour is checked.
  await page.resize(1280,900);
  const card=`(()=>{const d=document.querySelector('[role="dialog"][data-state="open"]');return d.classList.contains('card')?d:d.querySelector('.card')})()`;
  const cardStyle=()=>evaluate(`(()=>{const c=${card};return {width:c.style.width,height:c.style.height,resizable:c.classList.contains('modal-resizable')}})()`);
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");
  await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  assert.equal((await cardStyle()).resizable,true,"the citation card is resizable");
  await evaluate(`(()=>{const c=${card};c.style.width='1100px';c.style.height='700px';})()`);
  await cancel();
  await choose("table");await until("table dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Table'`),5000);
  const table=await cardStyle();
  assert.equal(table.resizable,false,"the table card is not resizable");
  assert.deepEqual([table.width,table.height],["",""],"a dragged citation size does not leak into the table dialog");
  await cancel();
  await choose("citation");await until("citation dialog",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);
  await until("dragged width restored",async()=>(await cardStyle()).width==="1100px",5000);
  await cancel();

  // Cross-reference and label dialogs use actual gathered target ids.
  await evaluate(`setupInsert('markdown',${JSON.stringify("# Intro\n\nBefore AFTER")})`);await evaluate("selectInsert(15)");
  await choose("cross-reference");await until("cross-reference dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Cross-reference'`),5000);
  const target=await evaluate(`document.querySelector('[role="dialog"][data-state="open"] select')?.options[1]?.value`);assert.ok(target,"cross-reference target is available");await field("Reference",target);await confirm();
  assert.match((await evaluate("insertState()" )).text,/\[[^\]]+\]\(#.+\)/,"cross-reference inserts a link");
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");await chooseIn("Document","label");await until("label dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Label / anchor'`),5000);await field("Label","sec-intro");await confirm();assert.match((await evaluate("insertState()" )).text,/sec-intro/);

  // Invalid dimensions are reported in the dialog and do not close it.
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");await choose("table");await until("invalid table dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Table'`),5000);await field("Rows",0);await evaluate(`[...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find(x=>x.textContent.trim()==='Insert').click()`);await until("dimension error",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [role="alert"], .insert-error')?.textContent.includes('Rows')`),5000);assert.equal(await dialogTitle(),"Table");await cancel();

  // Project image selection provides a preview and inserts the chosen source.
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");await choose("figure");await until("figure dialog",()=>evaluate(`document.querySelector('[role="dialog"][data-state="open"] [data-part="title"]')?.textContent.trim()==='Image / figure'`),5000);await field("Image","images/river.png");assert.equal(await evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"] img.insert-image-preview'))`),true);await confirm();assert.match((await evaluate("insertState()" )).text,/images\/river\.png/);
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");await choose('figure');
  await until('upload dialog',()=>evaluate('Boolean(document.querySelector(\'[role="dialog"][data-state="open"]\'))'),5000);
  await evaluate('(()=>{const input=document.querySelector(\'[role="dialog"][data-state="open"] input[type=file]\');const data=new DataTransfer();data.items.add(new File(["bytes"],"upload.png",{type:"image/png"}));input.files=data.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await until('upload path',()=>evaluate('document.querySelector(\'[role="dialog"][data-state="open"] select\')?.value === "images/upload.png"'),5000);
  await field("Image","images/river.png");assert.equal(await evaluate('[...document.querySelector(\'[role="dialog"][data-state="open"] select\').options].some((option)=>option.value==="images/upload.png")'),true,"an image uploaded in the dialog stays in the list after choosing another");await field("Image","images/upload.png");
  await confirm();assert.match((await evaluate('insertState()')).text,/images\/upload\.png/);
  await evaluate("setupInsert('markdown','alpha\\nbeta')");await evaluate("selectInsert(0,10)");
  await chooseIn("Lists","bulleted-list");
  await until("selection converted to list",async()=>/^\s*- alpha\n- beta/.test((await evaluate("insertState()")).text),5000);
  assert.deepEqual(await evaluate("targetChecks()"),{switched:false,readonly:false,staleRemount:false});
  await evaluate("setupInsert('markdown','0123456789ABCDEFGHIJ')");
  assert.deepEqual(await evaluate("selectionSnapshotCheck()"),{direction:"backward",primary:1,ranges:[[9,3],[14,12]]},"selection snapshots retain multiple directed ranges and their primary range");
  await evaluate("setupInsert('markdown','Alpha **bold** target omega')");
  await evaluate("switchToVisual()");
  await until("Visual editor ready",()=>evaluate("Boolean(document.querySelector('.ProseMirror'))"),5000);
  const visualInsert=await evaluate("visualInsertCheck()");
  assert.equal(visualInsert.stale,false,"a Source dialog cannot apply after switching to Visual");
  assert.equal(visualInsert.captured?.text,"target","Visual Insert captures the mapped Visual selection");
  assert.equal(visualInsert.ok,true,"Visual Insert accepts a current mapped selection");
  assert.equal(visualInsert.text,"Alpha **bold** INSERT omega","Visual Insert replaces the selected source range");
  await evaluate("setupInsert('markdown','Alpha **bold** target omega')");
  await evaluate("switchToVisual()");
  await until("Visual multi-file Insert ready",()=>evaluate("Boolean(document.querySelector('.ProseMirror'))"),5000);
  assert.deepEqual(await evaluate("visualMultiFileInsertCheck()"),{
    applied:true,
    afterInsert:["Beginning **bold** INSERT omega","Notes NEW end"],
    selection:{source:"INSERT",visible:"INSERT"},
    typed:true,
    afterTyping:["Beginning **bold** INSERTZ omega","Notes NEW end"],
    afterTypingUndo:["Beginning **bold** INSERT omega","Notes NEW end"],
    afterUndo:["Alpha **bold** target omega","Notes OLD end"],
    afterRedo:["Beginning **bold** INSERT omega","Notes NEW end"],
    snippetRefused:false,
    afterSnippetRefusal:["Beginning **bold** INSERT omega","Notes NXW end"],
    refused:false,
    afterRefusal:["Beginning **bold** INSERT omega","Notes NXW end"],
    beforeRoundTripRefusal:["Beginning **bold** INSERT omega","Notes NXW end"],
    roundTripRefused:false,
    afterRoundTripRefusal:["Beginning **bold** INSERT omega","Notes NXW end"],
  },"Visual Insert maps selection across setup edits, undoes and redoes both files together, and refuses a stale auxiliary edit");
  await evaluate("setupInsert('markdown','Alpha **bold** target omega')");
  await evaluate("switchToVisual()");
  await until("Visual Replace ready",()=>evaluate("Boolean(document.querySelector('.ProseMirror'))"),5000);
  const activeReplaced = ["Start **bold** NEW omega","Notes OLD end","Start bold NEW omega"];
  const bothReplaced = ["Start **bold** NEW omega","Notes NEW end","Start bold NEW omega"];
  assert.deepEqual(await evaluate("visualReplaceInCheck()"),{
    active:true,
    offscreen:true,
    badActive:false,
    badOffscreen:false,
    afterActive:activeReplaced,
    afterOffscreen:bothReplaced,
    afterRefusal:bothReplaced,
    afterOffscreenUndo:activeReplaced,
    afterActiveUndo:["Alpha **bold** target omega","Notes OLD end","Alpha bold target omega"],
    afterActiveRedo:activeReplaced,
    afterOffscreenRedo:bothReplaced,
    replacedContainer:false,
    afterContainerRefusal:bothReplaced,
  },"Visual Replace renders the active edit, gives each call its own undo step, and refuses invalid batches atomically");
  for (const surface of ["source", "visual"]) {
    await evaluate("setupInsert('markdown','OLD end')");
    if (surface === "visual") {
      await evaluate("switchToVisual()");
      await until("Visual undo test ready", () => evaluate(
        "Boolean(document.querySelector('.pm-paper')?.visualEditor?.view)"
      ), 5000);
    }
    assert.deepEqual(await evaluate(`replaceUndoCheck(${JSON.stringify(surface)})`), {
      typed: ["OLD end typed", "Notes OLD end"],
      active: { accepted: true, committed: true },
      offscreen: { accepted: true, committed: true },
      replaced: ["NEW end typed", "Notes NEW end"],
      typedAfterReplace: ["NEW end typed!", "Notes NEW end"],
      undone: [
        ["NEW end typed", "Notes NEW end"],
        ["NEW end typed", "Notes OLD end"],
        ["OLD end typed", "Notes OLD end"],
        ["OLD end", "Notes OLD end"],
      ],
    }, `${surface} undoes each Replace write and typing before and after them in separate steps`);
  }
  await evaluate("setupInsert('markdown','Alpha **bold** target omega')");
  assert.equal(await evaluate("replaceWhileVisualLoads()"),true,"Visual Replace accepts an edit while Visual loads");
  await until("Visual editor renders the replacement",()=>evaluate(
    "document.querySelector('.ProseMirror')?.textContent === 'Start bold target omega'"
  ),5000);
  assert.equal(await evaluate("visualSource()"),"Start **bold** target omega");
  await evaluate("setupInsert('markdown','Alpha target omega')");
  await evaluate("switchToVisual()");
  await until("Visual snippet Insert ready",()=>evaluate("Boolean(document.querySelector('.ProseMirror'))"),5000);
  const withSnippet = ["Beginning before first then second omega","Notes NEW end"];
  assert.deepEqual(await evaluate("visualSnippetInsertCheck()"),{
    applied:true,
    afterInsert:withSnippet,
    selection:{from:17,to:22,visible:"first"},
    sourceCaret:[18,18],
    nextField:"second",
    afterUndo:["Alpha target omega","Notes OLD end"],
    afterRedo:withSnippet,
  },"Visual snippet Insert carries its fields into Source and undoes and redoes both files together");
  await evaluate("setupInsert('markdown','Alpha target omega')");
  await evaluate("switchToVisual()");
  await until("Visual edit menu ready",()=>evaluate("Boolean(document.querySelector('.ProseMirror'))"),5000);
  const visualEdit = await evaluate("visualEditMenuCheck()");
  assert.equal(visualEdit.atCaret.copy,false,"the parked Source selection cannot enable Visual Copy");
  assert.equal(visualEdit.atCaret.cut,false,"the parked Source selection cannot enable Visual Cut");
  assert.equal(visualEdit.onSelection.copy,true);
  assert.equal(visualEdit.onSelection.comment,true);
  assert.equal(Boolean(visualEdit.onSelection.replace),true,"Visual offers guarded replacement");
  assert.equal(visualEdit.copy,"target");
  assert.deepEqual(visualEdit.annotations.map(({verb,from,to})=>[verb,from,to]),[["comment",6,12]]);
  assert.equal(visualEdit.bold,"Alpha **target** omega");
  assert.equal(visualEdit.undo,"Alpha target omega");
  assert.equal(visualEdit.cutCopy,"target");
  assert.equal(visualEdit.cut,"Alpha  omega");
  assert.equal(visualEdit.paste,"Alpha **PASTE** omega");
  assert.deepEqual(visualEdit.all,[0,visualEdit.paste.length]);
  if (visualEdit.parked !== null) {
    assert.equal(visualEdit.parked,"Alpha","Visual Select All leaves the Source selection parked");
  }
  assert.equal(visualEdit.focused,true);
  assert.equal(visualEdit.stale,true,"a Visual selection change invalidates an outstanding clipboard read");
  assert.equal(visualEdit.staleCut,true,"a Visual selection change invalidates an outstanding clipboard write for Cut");
  assert.equal(visualEdit.afterStale,visualEdit.paste);
  await evaluate(`setupInsert('markdown', ${JSON.stringify("---\ntitle: Private\n---\n\nVisible paragraph")})`);
  await evaluate("switchToVisual()");
  await evaluate("waitVisual('Visible paragraph')");
  assert.equal(await evaluate("selectAllRange()"), null, "Visual Select All cannot include a hidden preamble");
  await evaluate("setupInsert('markdown','Before')");await evaluate("selectInsert(6)");await choose("footnote");await until("footnote inserted",()=>evaluate("insertState().text.includes('[^note-1]')"),5000);assert.match((await evaluate("insertState()")).text,/^Before\[\^note-1\]\n\n\[\^note-1\]: Note\./);
  assert.deepEqual(await evaluate("atomicSetupCheck()"),{applied:true,undone:true,conflict:false,text:"BEFPEERORE AFTER"});
  for (const useSnippet of [false, true]) {
    assert.deepEqual(await evaluate(`refusedSourceInsertCheck(${useSnippet})`), {
      refused: false,
      afterRefusal: ["Before AFTER", "Before AFTER", "Notes OLD end"],
      retried: true,
      afterRetry: ["Before INSERTED AFTER", "Before INSERTED AFTER", "Notes NEW end"],
      afterUndo: ["Before AFTER", "Before AFTER", "Notes OLD end"],
    }, `Source Insert preflights the active transaction before writing either file (snippet: ${useSnippet})`);
  }
  for (const surface of ["source", "visual"]) {
    await evaluate("setupInsert('markdown','Alpha target omega')");
    if (surface === "visual") {
      await evaluate("switchToVisual()");
      await until("Visual Insert ready for setup edits", () => evaluate("Boolean(document.querySelector('.ProseMirror'))"), 5000);
    }
    assert.deepEqual(await evaluate(`insertSetupOverlapCheck(${JSON.stringify(surface)})`), {
      refused: false,
      afterRefusal: ["Alpha target omega", "Notes OLD end"],
      applied: true,
      selected: "NSE",
      reused: false,
      afterInsert: ["Start before INSERT omega", "Notes NEW\n end"],
    }, `${surface} Insert preflights auxiliary overlaps and maps selection past setup at the insertion boundary`);
  }
  const insertedSource = "Header\nBefore AFTER priorX\n";
  for (const keys of ["default", "vim"]) {
    const sourceBatch = await evaluate(`sourceBatchAfterVisualCheck(${JSON.stringify(keys)})`);
    assert.deepEqual(sourceBatch, {
      applied: true,
      afterInsert: [insertedSource, "Notes Also NEW end"],
      caret: insertedSource.length,
      afterTyping: [insertedSource + "!", "Notes Also NEW end"],
      afterTypingUndo: [insertedSource, "Notes Also NEW end"],
      afterUndo: ["Before AFTER prior", "Notes OLD end"],
    }, `After switching from Visual to Source with ${keys} keys, Insert normalizes CRLF and undo reverses typing and the two-file Insert in separate steps`);
  }
  assert.deepEqual(await evaluate("partiallyWrittenInsertCheck()"), {
    failure: "The insertion stopped before finishing. Changes already made are preserved.",
    secondaryRefused: true,
    afterFailure: ["Before INSERTED AFTER", "Before INSERTED AFTER", "Notes OLD end"],
    afterUndo: ["Before AFTER", "Before AFTER", "Notes OLD end"],
    retry: false,
    afterRetry: ["Before AFTER", "Before AFTER", "Notes OLD end"],
    fresh: true,
    afterFresh: ["Before INSERTED AFTER", "Before INSERTED AFTER", "Notes NEW end"],
  }, "A partial Source Insert reports the saved changes and consumes the captured target even after undo");
  assert.deepEqual(await evaluate("filteredSourceReplaceCheck()"), {
    refused: { accepted: false, committed: false },
    afterRefusal: "Before AFTER",
    applied: { accepted: true, committed: true },
    afterRetry: "Earlier AFTER",
    partial: { accepted: false, committed: true },
    afterPartial: "Earlier LATER",
  }, "Source Replace distinguishes filtered edits that committed text from clean refusals");
  const trackedInsert=await evaluate("trackedMultiFileInsertCheck()");
  assert.equal(trackedInsert.ok,false,"a missing cross-file target is rejected before either edit is applied");
  assert.equal(trackedInsert.retry,true,"the tracked editor accepts a valid multi-file insertion");
  assert.equal(trackedInsert.projectedEdit,true,"a projected collision-suffixed target receives the cross-file edit");
  assert.match(trackedInsert.path,/ \(2\)\.tex$/,"the edit targets the collision-suffixed projection selected by text ID");
  assert.equal(trackedInsert.refusedUnchanged,true,"the refused insertion wrote into another file");
  assert.deepEqual(trackedInsert.changeFiles,trackedInsert.expectedFiles,"the tracked Insert and its cross-file edit are each recorded as a change in their own file");
  assert.match(trackedInsert.shown,/Before TRACKED AFTER/);
  assert.deepEqual(await evaluate("fileIdentityCheck()"),{ok:false,active:"Before AFTER",old:"NOTES",replaced:"NOTES"},"an edit to a path that now names another file is refused before anything is written");
  assert.deepEqual(await evaluate("splitSurrogateInsertCheck()"), {
    ok: false, editor: "Before AFTER", active: "Before AFTER", auxiliary: "A😀B",
  }, "an auxiliary edit that splits a surrogate pair is rejected before changing the active file");
  assert.deepEqual(await evaluate("splitActiveSurrogateInsertCheck()"), {
    ok: false, editor: "A😀B", active: "A😀B",
  }, "an additional edit that splits a surrogate pair in the active file is rejected before dispatch");
  assert.deepEqual(await evaluate("sourceBibliographyContainerCheck()"), {
    refused: true, untouched: true, insertedWhileStale: false, rebound: true, focused: false, insertedAfterRebind: false,
  }, "Source rejects stale writes, then rebinds without taking focus or reviving an old Insert target");
  await page.command("Input.insertText", { text: "TYPED " });
  await until("Source typing commits to the replacement container", () => evaluate("sourceContainerText().endsWith('Before TYPED REPLACED')"), 5000);
  assert.match((await evaluate("insertState()")).text, /Before TYPED REPLACED$/);
  await evaluate("setupInsert('quarto')");await evaluate("selectInsert(7)");await chooseIn("Document","toc");await until("Quarto TOC",()=>evaluate(`Boolean(document.querySelector('[role="dialog"][data-state="open"]'))`),5000);await confirm();assert.match((await evaluate("insertState()")).text,/toc: true/);
  // A snippet inserts its placeholders as CodeMirror fields: the first is selected, and Tab moves to the next.
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");
  await evaluate("snippetInsert()");
  assert.equal((await evaluate("insertState()")).text,"Before \\frac{a}{b}AFTER","a snippet inserts its text at the caret");
  assert.equal((await evaluate("insertState()")).selection,"a","the first placeholder is selected");
  await evaluate("dispatchTab()");
  assert.equal((await evaluate("insertState()")).selection,"b","Tab moves to the next placeholder");
  await evaluate("undoInsert()");
  assert.equal((await evaluate("insertState()")).text,"Before AFTER","the whole snippet is one undo step");

  // The top level offers the two palettes. They open overlays, insert nothing, and are never disabled.
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");await openMenu();
  await until("palette openers listed",()=>evaluate(`Boolean(document.querySelector('[data-scope="menu"][data-part="item"][data-value="palette:symbols"]'))&&Boolean(document.querySelector('[data-scope="menu"][data-part="item"][data-value="palette:math"]'))`),5000);
  await until("Symbols palette opener on screen",()=>onScreen("palette:symbols"),5000);
  await click('[data-scope="menu"][data-part="item"][data-value="palette:symbols"]');
  await until("symbols palette requested",()=>evaluate("window.paletteRequests.includes('symbols')"),5000);
  assert.equal((await evaluate("insertState()")).text,"Before AFTER","a palette opener inserts nothing");

  // The top level is the seven common actions, the two palettes, then six sub-menus, in order.
  await evaluate("setupInsert('markdown','Before AFTER')");await evaluate("selectInsert(7)");await openMenu();
  const topLevel=await evaluate(`(()=>{const trigger=document.querySelector('[data-scope="menu"][data-part="trigger"]');const content=document.getElementById(trigger.getAttribute('aria-controls'));const contentPart='[data-scope="menu"][data-part="content"]';return [...content.querySelectorAll('[data-scope="menu"][data-part="item"],[data-scope="menu"][data-part="trigger-item"]')].filter(node=>node.closest(contentPart)===content).map(node=>node.dataset.part==='item'?node.dataset.value:'submenu:'+node.textContent.trim());})()`);
  assert.deepEqual(topLevel,["figure","table","citation","cross-reference","footnote","link","heading","inline-math","display-math","palette:symbols","palette:math","submenu:Lists","submenu:Theorems","submenu:Blocks","submenu:Document","submenu:Layout"],"Insert has nine direct items, two palettes and five sub-menus");
  // An item in a sub-menu inserts like one at the top level.
  await chooseIn("Layout","horizontal-rule");
  await until("horizontal rule from a sub-menu inserted",()=>evaluate("/\\*\\*\\*/.test(insertState().text)"),5000);
  console.log("insert-browser: Skeleton table dialogs in all four formats, selection wrapping, remote anchors, undo, file switch and readonly guards passed");
} catch(error) {console.error(await page?.evaluate("({errors:window.testErrors,dialogs:[...document.querySelectorAll('[role=dialog]')].map(x=>({title:x.textContent,state:x.dataset.state})),documentText:document.querySelector('.pm-paper')?.visualEditor?.getSource() ?? document.querySelector('.cm-content')?.textContent})"));throw error;} finally {await page?.close();server?.close();removeTemporary(temporary);}
