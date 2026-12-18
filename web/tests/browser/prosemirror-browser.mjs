import { checkV2TableNavigation } from "../../../tools/pm/v2-table-navigation-browser.mjs";
import { checkV2Explore } from "../../../tools/pm/v2-explore-browser.mjs";
import { checkWriting } from "../../../tools/pm/v2-writing-browser.mjs";
import { checkStructure } from "../../../tools/pm/v2-writing-structure.mjs";
import { checkWritingPeers } from "../../../tools/pm/v2-writing-peers.mjs";
import { checkV2Outputs } from "../../../tools/pm/v2-outputs-browser.mjs";
import { checkV2Touch } from "../../../tools/pm/v2-touch-browser.mjs";
import { checkV2Display } from "../../../tools/pm/v2-display-browser.mjs";
import { checkV2Citation } from "../../../tools/pm/v2-citation-browser.mjs";
import { checkV2AppBench } from "../../../tools/pm/v2-app-bench.mjs";
import { checkV2Recovery } from "../../../tools/pm/v2-recovery-browser.mjs";
import { checkV2Preview } from "../../../tools/pm/v2-preview-browser.mjs";
import { checkV2Lists } from "../../../tools/pm/v2-lists-browser.mjs";
import { checkV2Annotations } from "../../../tools/pm/v2-annotations-browser.mjs";
import { checkV2Org } from "../../../tools/pm/v2-org-browser.mjs";
import { checkV2Search } from "../../../tools/pm/v2-search-browser.mjs";
import { checkV2CopySource } from "../../../tools/pm/v2-copy-source-browser.mjs";
import { checkV2Styles } from "../../../tools/pm/v2-styles-browser.mjs";
import { checkV2PeerReview } from "../../../tools/pm/v2-peer-review-browser.mjs";
import { checkV2Review } from "../../../tools/pm/v2-review-browser.mjs";
import { checkV2Vim } from "../../../tools/pm/v2-vim-browser.mjs";
import { checkV2FigureTex } from "../../../tools/pm/v2-figuretex-browser.mjs";
import { checkV2Peers } from "../../../tools/pm/v2-peers-browser.mjs";
import { checkV2PeerFuzz } from "../../../tools/pm/v2-peer-fuzz.mjs";
import { checkV2Figure } from "../../../tools/pm/v2-figure-browser.mjs";
import { checkV2Bridge } from "../../../tools/pm/v2-bridge-browser.mjs";
import { checkConcurrentPeer } from "../../../tools/pm/concurrent-peer.mjs";
import { checkMathLayout } from "../../../tools/pm/math-layout-browser.mjs";
import { checkProofing } from "../../../tools/pm/proofing-browser.mjs";
import { ephemeralMirror } from "../helpers/ephemeral-mirror.mjs";
import { checkLateLayout } from "../../../tools/pm/late-layout-browser.mjs";
import { checkTemplateProse } from "../../../tools/pm/template-prose-browser.mjs";
import { checkOrca } from "../../../tools/pm/orca-browser.mjs";
import { createDesktopLinuxTrial } from "../../../tools/pm/desktop-linux.mjs";
import { checkNativeIme } from "../../../tools/pm/native-ime.mjs";
import { checkCitationInsertion } from "../../../tools/pm/citation-browser-cases.mjs";
// Verify the ProseMirror surface stays connected to the same collaborative
// document as the existing CodeMirror editor.
import { checkBoxEditing } from "../../../tools/pm/box-browser-cases.mjs";
import { checkBoldClear } from "../../../tools/pm/bold-clear-browser.mjs";
import { checkEntity } from "../../../tools/pm/entity-browser.mjs";
import { checkFixedEnter } from "../../../tools/pm/fixed-enter-browser.mjs";
import { checkContainers } from "../../../tools/pm/container-browser.mjs";
import { checkPercent } from "../../../tools/pm/percent-browser.mjs";
import { checkStars } from "../../../tools/pm/stars-browser.mjs";
import { checkBlankToolbar } from "../../../tools/pm/blank-toolbar-browser.mjs";
import { checkListSpaces } from "../../../tools/pm/list-spaces-browser.mjs";
import { checkReadingOrder } from "../../../tools/pm/reading-order.mjs";
import { checkMarkdownFinal } from "../../../tools/pm/markdown-final-browser.mjs";
import { checkFinalBlocks } from "../../../tools/pm/quarto-final-blocks-browser.mjs";
import { checkFinalCells } from "../../../tools/pm/quarto-final-cells-browser.mjs";
import { checkLatexFinal } from "../../../tools/pm/latex-final-browser.mjs";
import { checkStaleObject } from "../../../tools/pm/stale-object-browser.mjs";
import { checkGridComposition } from "../../../tools/pm/grid-composition-browser.mjs";
import { checkReferencesGrid } from "../../../tools/pm/references-grid-browser.mjs";
import { checkRawTex } from "../../../tools/pm/markdown-raw-tex-browser.mjs";
import { checkQuartoNested } from "../../../tools/pm/quarto-nested-browser.mjs";
import { checkMetaNames } from "../../../tools/pm/quarto-meta-names-browser.mjs";
import { checkTypstUrl } from "../../../tools/pm/typst-url-browser.mjs";
import { checkTypfig } from "../../../tools/pm/typfig-browser.mjs";
import { checkTypkeys, checkTypstMiddleRow } from "../../../tools/pm/typkeys-browser.mjs";
import { checkRowGuard } from "../../../tools/pm/row-guard-browser.mjs";
import { checkContainerBlank } from "../../../tools/pm/container-blank-browser.mjs";
import { checkContainerCancellation } from "../../../tools/pm/cancel-container-browser.mjs";
import { checkPasteStyles } from "../../../tools/pm/paste-styles-browser.mjs";
import { checkInlineContract } from "../../../tools/pm/inline-contract-browser.mjs";
import { checkRotate } from "../../../tools/pm/rotate-browser.mjs";
import { checkLeading } from "../../../tools/pm/leading-browser.mjs";
import { checkLabel } from "../../../tools/pm/label-browser.mjs";
import { checkQuartoSpace } from "../../../tools/pm/quarto-space-browser.mjs";
import { checkLatexItem } from "../../../tools/pm/latex-item-browser.mjs";
import { checkHtmlDrop } from "../../../tools/pm/html-drop-browser.mjs";
import { checkHtmlTable } from "../../../tools/pm/html-table-browser.mjs";
import { checkLongtable } from "../../../tools/pm/longtable-browser.mjs";
import { checkEmptyRow } from "../../../tools/pm/empty-row-browser.mjs";
import { checkEmptyParagraph } from "../../../tools/pm/empty-paragraph-browser.mjs";
import { checkThreepart } from "../../../tools/pm/threepart-browser.mjs";
import { checkSubfloat } from "../../../tools/pm/subfloat-browser.mjs";
import { checkTableSpaces } from "../../../tools/pm/table-space-browser.mjs";
import { checkGridEditing } from "../../../tools/pm/grid-browser-cases.mjs";
import { checkSessionDraftRecovery } from "../../../tools/pm/session-drafts-browser.mjs";
import { checkDialogDraftRecovery } from "../../../tools/pm/dialog-drafts-browser-cases.mjs";
import { checkListEnter } from "../../../tools/pm/list-enter-browser-cases.mjs";
import { checkUnicodeVim } from "../../../tools/pm/unicode-vim-browser.mjs";
import { checkUnicodeSearch } from "../../../tools/pm/unicode-search-browser.mjs";
import { checkUnicodeLanding } from "../../../tools/pm/unicode-landing-browser.mjs";
import { checkHiddenComments } from "../../../tools/pm/hidden-comments-browser.mjs";
import { checkClipboard, readCopyEventText } from "../../../tools/pm/clipboard-browser-cases.mjs";
import { checkImeComposition, checkPortableComposition } from "../../../tools/pm/ime-browser-cases.mjs";
import { checkFrameControls } from "../../../tools/pm/frame-browser-cases.mjs";
import { checkFigureGallery } from "../../../tools/pm/gallery-browser.mjs";
import { checkTypstFigureShapes } from "../../../tools/pm/typst-figure-shapes-browser.mjs";
import { runHeldoutCases } from "../../../tools/pm/heldout-browser.mjs";
import { runCases as run_a11ycheck } from "../../../tools/pm/a11ycheck.mjs";
import { runCases as runInteractionStability } from "../../../tools/pm/interaction-stability.mjs";
import { runCases as runPunctuation } from "../../../tools/pm/punctuation-browser.mjs";
import { runCases as runTitlePresentation } from "../../../tools/pm/title-presentation.mjs";
import { runCases as runPreviewStyle } from "../../../tools/pm/preview-style-browser.mjs";
import { runCases as runAccessibility } from "../../../tools/pm/accessibility-browser.mjs";
import { runCases as runTouch } from "../../../tools/pm/touch-browser.mjs";
import { runCases as run_figcase } from "../../../tools/pm/figcase.mjs";
import { runCases as run_gridcase } from "../../../tools/pm/gridcase.mjs";
import { runCases as run_vimcase } from "../../../tools/pm/vimcase.mjs";
import { runCases as runFootnoteCases } from "../../../tools/pm/mdnotes-browser.mjs";
import { runCases as runDeclarationCases } from "../../../tools/pm/recases.mjs";
import { checkPeerReview } from "../../../tools/pm/peers-browser-cases.mjs";
import { checkPandocStyles } from "../../../tools/pm/pandoc-styles-browser-cases.mjs";
import { checkQuartoCells } from "../../../tools/pm/cells-browser-cases.mjs";
import { checkTables } from "../../../tools/pm/table-browser-cases.mjs";
import { runCases as checkBibliography } from "../../../tools/pm/bib-browser.mjs";
import { runCases as checkFrontmatter } from "../../../tools/pm/frontmatter-browser.mjs";
import { checkTypstRepro } from "../../../tools/pm/typst-repro.mjs";
import { runCases as checkEditedDeletion } from "../../../tools/pm/table-delete-edited-browser.mjs";
import { runCases as checkBlockDeletion } from "../../../tools/pm/delete-block-browser.mjs";
import { runCases as checkToolbarFormatting } from "../../../tools/pm/toolbar-format-browser.mjs";
import { checkVimObjects } from "../../../tools/pm/vim-browser-cases.mjs";
import { checkReview } from "../../../tools/pm/review-browser-cases.mjs";
import { checkHiddenLanguageMode } from "../../../tools/pm/hidden-language-browser-cases.mjs";
import { checkParagraphs } from "../../../tools/pm/paragraph-browser-cases.mjs";
import { checkLinkedNavigation } from "../../../tools/pm/linked-navigation-browser-cases.mjs";
import { checkLongSession, checkPerformance, longSessionFilters, performanceFilters } from "../../../tools/pm/performance-browser-cases.mjs";
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";

import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { rmSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { loroAlias, contentType } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-prosemirror-browser-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const exploreV2 = process.env.LIBREPAPER_PM_V2_EXPLORE === "1";
const wasm = Object.fromEntries(["typst", "typst-syntax", "org"].map(name => {
  const bytes = readFileSync(join(root, "web/wasm", name + ".wasm"));
  const digest = createHash("sha256").update(bytes).digest("hex");
  return [name, { bytes, digest }];
}));
const samples = {
  latex: { format: "latex", ext: "tex", source: String.raw`\documentclass{article}
\begin{document}
\section{Intro}
Editable LaTeX paragraph with \mystery[short]{opaque argument} intact.
\end{document}`, phrase: "intact." },
  typst: { format: "typst", ext: "typ", source: "= Intro\n\nEditable Typst paragraph with #mystery(value: [opaque]) intact.", phrase: "intact." },
  markdown: { format: "markdown", ext: "md", source: "---\ntitle: Local paper\n---\n\nEditable Markdown paragraph.\n\n```r\n#| echo: false\nx <- 1\n```", phrase: "Editable Markdown paragraph." },
  quarto: { format: "quarto", ext: "qmd", source: "---\ntitle: Quarto paper\nformat: html\n---\n\nEditable Quarto paragraph.\n\n![Caption](chart.svg){width=78%}\n\n```{r}\n#| echo: false\nx <- 1\n```", phrase: "Editable Quarto paragraph." },
};
const commentCases = {
  latex: { format: "latex", ext: "tex", source: String.raw`\documentclass{article}
\begin{document}
Alpha % inline note hidden from Visual
beta.

% standalone note hidden from Visual

Gamma.
\end{document}` },
  typst: { format: "typst", ext: "typ", source: `#set text(lang: "en")\n\nAlpha // inline note hidden from Visual\nbeta.\n\n// standalone note hidden from Visual\n\nGamma.` },
  markdown: { format: "markdown", ext: "md", source: `Alpha <!-- inline note hidden from Visual --> beta.\n\n<!-- standalone note hidden from Visual -->\n\nGamma.` },
  quarto: { format: "quarto", ext: "qmd", source: `---\ntitle: Comment preservation\nformat: html\n---\n\nAlpha <!-- inline note hidden from Visual --> beta.\n\n<!-- standalone note hidden from Visual -->\n\nGamma.` },
};
const vimCases = {
  latex: { format: "latex", ext: "tex", source: String.raw`\documentclass{article}
\begin{document}
\section{Navigation}
Repeated same same same.
The \textbf{targetword} remains bold.
${"Visible-row navigation uses words long enough to wrap across the page. ".repeat(28)}
\section{Ending}
endingtoken
\end{document}` },
  typst: { format: "typst", ext: "typ", source: `= Navigation\n\nRepeated same same same.\n\nThe *targetword* remains bold.\n\n${"Visible-row navigation uses words long enough to wrap across the page. ".repeat(28)}\n\n= Ending\n\nendingtoken` },
  markdown: { format: "markdown", ext: "md", source: `# Navigation\n\nRepeated same same same.\n\nThe **targetword** remains bold.\n\n${"Visible-row navigation uses words long enough to wrap across the page. ".repeat(28)}\n\n# Ending\n\nendingtoken` },
  quarto: { format: "quarto", ext: "qmd", source: `---\ntitle: Vim navigation\n---\n\n# Navigation\n\nRepeated same same same.\n\nThe **targetword** remains bold.\n\n${"Visible-row navigation uses words long enough to wrap across the page. ".repeat(28)}\n\n# Ending\n\nendingtoken` },
};
const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import { LoroDoc } from "loro-crdt";`,
  `import * as trialLatex from ${JSON.stringify(join(root, "web/src/lib/latex.js"))}; window.configureLateLayoutLatex = url => trialLatex.at(url);`,
  `import { listChanges, reject, accept } from ${JSON.stringify(join(root, "web/src/lib/track-changes.js"))};`,
  `import { documentFonts } from ${JSON.stringify(join(root, "web/src/lib/document-fonts.js"))}; window.documentFonts = documentFonts;`,
  `import houseCss from ${JSON.stringify(join(root, "web/src/lib/house-css.js"))}; window.houseCss = houseCss;`,
  `import Editor from ${JSON.stringify(join(root, "web/src/components/Editor.svelte"))};`,
  `import { createPositionMap } from ${JSON.stringify(join(root, "web/src/lib/prosemirror/positions.js"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `const samples = ${JSON.stringify(samples)};`,
  `const commentCases = ${JSON.stringify(commentCases)};`,
  `const vimCases = ${JSON.stringify(vimCases)};`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(Object.fromEntries(Object.entries(wasm).map(([name, value]) => [name, `/wasm/${value.digest}/${name}.wasm`])))};`,
  `document.documentElement.dataset.theme = "librepaper"; document.documentElement.dataset.palette = "librepaper"; document.documentElement.dataset.mode = "light";`,
  `let current; let peerCurrent;`,
  `window.fixtureBibliography = request => ({entries:request.texts["refs.bib"]?[{key:"smith2020",type:"article",authors:["Jane Smith"],title:"Relevant study",year:"2020",container:"Journal"}]:[],diagnostics:[]});`,
  `window.mountPaper = async (name, withComments=false, keys="default", useVimCase=false, extraProps={}) => { window.disposePeerPapers?.(); if (current) { current.component.$destroy(); current.session.leave(); current.host.remove(); current = null; } const spec=(withComments?commentCases:useVimCase?vimCases:samples)[name]; const host=document.createElement("main"); document.body.append(host); const session=joinSession({send:()=>{},mayEdit:true}); const file=session.addText((withComments?"comments.":"paper.")+spec.ext,spec.source); const props={...extraProps}; if(props.assetFixture){for (const [path,sha] of Object.entries(props.assetFixture)) session.putAsset(path,sha);delete props.assetFixture;}if(props.citationFixture){const bib=props.citationFixture;delete props.citationFixture;session.addText("refs.bib",bib);props.analyze=window.fixtureBibliography;} const component=createClassComponent({component:Editor,target:host,props:{session,format:spec.format,file,keys,visual:true,imageUrl:async () => "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='50'/%3E",editable:true,...props}}); await tick(); current={host,session,file,component,format:spec.format}; return session.textOf(file).toString(); };`,
  `window.mountCustomPaper = async (format,source,keys="default",extraProps={}) => {
    const saved = samples[format];
    samples[format] = { format, ext: format, ...saved, source };
    try { return await window.mountPaper(format,false,keys,false,extraProps); }
    finally { samples[format] = saved; }
  };`,
  `window.editorComponent = () => current.component;`,
  `window.activePeer = () => current.session.doc.peerIdStr; window.activeFile = () => current.file; window.changes = () => listChanges(current.session.doc); window.decide = (id,yes) => (yes ? accept : reject)(current.session.doc,id);`,
  `window.addTestFile = (path,text) => current.session.addText(path,text);
  window.showTestFile = async (id,format) => { current.file=id; current.format=format; current.component.$set({file:id,format}); await tick(); };`,
  `window.currentText = () => current.session.textOf(current.file).toString();`,
  `window.prepareCopiedSession = () => {
    const first = current.session;
    const second = joinSession({send:()=>{},mayEdit:true});
    second.doc.import(first.doc.export({mode:"snapshot"}));
    window.draftSessions = {first,second,file:current.file,component:current.component};
    return current.file;
  };
  window.selectCopiedSession = async which => {
    const pair = window.draftSessions;
    if (!pair || pair.component !== current.component) throw Error("The mounted Editor changed");
    current.session = pair[which];
    current.component.$set({session:current.session,file:pair.file});
    await tick();
  };
  window.disposeCopiedSession = async () => {
    const pair = window.draftSessions;
    if (!pair) return;
    await window.selectCopiedSession("first");
    pair.second.leave();
    delete window.draftSessions;
  };`,
  `window.nativePositionAt = (x,y) => { const pm=document.querySelector(".pm-paper").pmEditor; const point=pm.posAtCoords({left:x,top:y}); const map=createPositionMap(pm.state.doc,window.currentText(),current.format); return point ? map.toSource(point.pos,1) : null; }; window.coordsAtNative = offset => { const pm=document.querySelector(".pm-paper").pmEditor; const map=createPositionMap(pm.state.doc,window.currentText(),current.format); const pos=map.toVisual(offset,1); return pos == null ? null : pm.coordsAtPos(pos); };`,
  `window.remoteInsert = (text, at) => { const target=current.session.doc; const peer=new LoroDoc(); peer.import(target.export({mode:"snapshot"})); peer.getMap("files").get(current.file).insert(at,text); peer.commit(); target.import(peer.export({mode:"update",from:target.oplogVersion()})); };`,
  `window.remoteDelete = (from, to) => { const target=current.session.doc; const peer=new LoroDoc(); peer.import(target.export({mode:"snapshot"})); peer.getMap("files").get(current.file).delete(from,to-from); peer.commit(); target.import(peer.export({mode:"update",from:target.oplogVersion()})); };`,
  `window.switchSource = async visual => { current.component.$set({visual}); await tick(); };`,
  `window.selectionRange = () => { const selection=document.querySelector(".pm-paper").pmEditor.state.selection; return [selection.from,selection.to]; };`,
  `window.caretAt = (needle, offset=0) => {
    const host = document.querySelector(".pm-paper"), pm = host.pmV2?.view ?? host.pmEditor;
    let target;
    pm.state.doc.descendants((node, pos) => {
      if (target == null && node.isText && node.text.includes(needle)) target = pos + node.text.indexOf(needle) + offset;
    });
    if (target == null) return false;
    pm.dispatch(pm.state.tr.setSelection(pm.state.selection.constructor.near(pm.state.doc.resolve(target))));
    pm.focus();
    return true;
  };`,
  `window.wordAtCaret = () => { const pm=document.querySelector(".pm-paper").pmEditor; const $head=pm.state.doc.resolve(pm.state.selection.head); const text=$head.parent.textContent; const offset=Math.min($head.parentOffset,Math.max(0,text.length-1)); return [...text.matchAll(/[\\p{L}\\p{N}_]+/gu)].find(match => match.index <= offset && offset < match.index+match[0].length)?.[0] ?? ""; };`,
  `window.visibleRowAtCaret = () => { const pm=document.querySelector(".pm-paper").pmEditor; const selection=pm.state.selection; const parent=selection.$head.parent; const tops=new Set(); pm.state.doc.descendants((node,pos) => { if (!node.isText || pm.state.doc.resolve(pos).parent !== parent) return; for(let offset=0;offset<=node.nodeSize;offset++){ try { tops.add(Math.round(pm.coordsAtPos(pos+offset).top)); } catch {} } }); const sorted=[...tops].sort((a,b)=>a-b); const caret=Math.round(pm.coordsAtPos(selection.head).top); let best=0; for(let i=1;i<sorted.length;i++) if(Math.abs(sorted[i]-caret)<Math.abs(sorted[best]-caret)) best=i; return {row:best,top:caret,head:selection.head}; };`,
  `window.mountPeerPapers = async spec => {
    if (current) { current.component.$destroy(); current.session.leave(); current.host.remove(); current = null; }
    window.disposePeerPapers();
    const pair = { file: "", left: null, right: null, events: {left: [], right: []}, delayed: false, queued: [] };
    const forward = (side, message) => {
      const target = pair[side === "left" ? "right" : "left"];
      if (!target) return;
      if (message.type === "doc-update" && spec.untracked && pair.delayed) { pair.queued.push({ side, update: message.update }); return; }
      if (message.type === "doc-update") target.session.apply(message.update);
      else if (message.type === "doc-presence") target.session.applyPresence(message.update);
    };
    pair.left = {session: joinSession({send: message => forward("left",message),mayEdit:true,name:"Reviewer",accountId:"reviewer"})};
    pair.file = pair.left.session.addText("paper."+spec.ext,spec.source);
    pair.right = {session: joinSession({send: message => forward("right",message),mayEdit:true,suggestOnly:!spec.untracked,name:"Writer",accountId:"writer"})};
    pair.right.session.doc.import(pair.left.session.doc.export({mode:"snapshot"}));
    for (const side of ["left","right"]) {
      const host=document.createElement("main"); host.dataset.peer=side; host.style.cssText="width:48vw; min-height:70vh; display:inline-block; vertical-align:top;"; document.body.append(host);
      pair[side].host=host;
      pair[side].component=createClassComponent({component:Editor,target:host,props:{session:pair[side].session,format:spec.format,file:pair.file,keys:"default",visual:true,imageUrl:async()=>"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='50'/%3E",editable:true,tracking:!spec.untracked&&side==="left",suggestOnly:!spec.untracked&&side==="right",me:side==="left"?{who:"reviewer",author:"Reviewer"}:{who:"writer",author:"Writer"},annotating:spec.annotating ?? true,oncomment:id=>pair.events[side].push(["comment",id]),onchangeselect:id=>pair.events[side].push(["change",id]),onannotate:(verb,selection)=>pair.events[side].push([verb,selection])}});
    }
    await tick(); peerCurrent=pair; return spec.source;
  };`,
  `window.peerDelayUpdates = () => { peerCurrent.delayed = true; };
  window.peerReconnect = () => {
    const pair = peerCurrent;
    pair.delayed = false;
    const queued = pair.queued.splice(0);
    for (const item of queued) pair[item.side === "left" ? "right" : "left"].session.apply(item.update);
    return queued.map(item => item.side);
  };`,
  `window.peerText = side => peerCurrent[side].session.textOf(peerCurrent.file).toString();
  window.peerChanges = side => listChanges(peerCurrent[side].session.doc);
  window.peerDecide = (side,id,yes) => (yes?accept:reject)(peerCurrent[side].session.doc,id);
  window.peerCaretAt = (side,needle,offset=0) => { const pm=peerCurrent[side].host.querySelector(".pm-paper").pmEditor; let target=null; pm.state.doc.descendants((node,pos)=>{if(target==null&&node.isText&&node.text.includes(needle)) target=pos+node.text.indexOf(needle)+offset;}); if(target==null)return false; pm.dispatch(pm.state.tr.setSelection(pm.state.selection.constructor.near(pm.state.doc.resolve(target)))); pm.focus(); return true; };
  window.peerSelectSource = (side,from,to) => peerCurrent[side].component.selectIn(peerCurrent.file,from,to);
  window.peerSetComments = (side,marks) => peerCurrent[side].component.setCommentMarks(marks.map(mark=>({...mark,file:peerCurrent.file})));
  window.peerSetAuthorship = side => { const peer=peerCurrent[side].session.doc.peerIdStr; const name=side==="left"?"Reviewer":"Writer"; peerCurrent[side].component.$set({authorship:{authors:new Map([[peer,{name,accountId:name.toLowerCase(),firstSeen:new Date(),agent:false}]]),only:null}}); };
  window.peerEvents = (side,clear=false) => { if(clear) peerCurrent.events[side]=[]; return peerCurrent.events[side]; };
  window.peerLastEvent = side => peerCurrent.events[side].at(-1);`,
  `window.disposePeerPapers = () => { if (!peerCurrent) return; for (const side of ["left","right"]) { peerCurrent[side].component.$destroy(); peerCurrent[side].session.leave(); peerCurrent[side].host.remove(); } peerCurrent = null; };`,
].join("\n");
writeFileSync(entry, pageSource);

let server, browser, desktopTrial, lateLayoutMirror;
try {
  if (process.env.LIBREPAPER_PM_LATE_LAYOUT === "1" && process.env.MIRROR) lateLayoutMirror = await ephemeralMirror(process.env.MIRROR);
  await build({
    configFile: false, root: join(root, "web"),
    define: { __KATEX__: JSON.stringify("/katex/") }, resolve: { alias: loroAlias },
    plugins: [tailwindcss(), svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "prosemirror-check.js", cssFileName: "prosemirror-check" } },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (path.startsWith("/wasm/")) {
      const name = path.split("/").at(-1).replace(/\.wasm$/, "");
      if (wasm[name]) { response.setHeader("Content-Type", "application/wasm"); response.end(wasm[name].bytes); return; }
    }
    if (path.startsWith("/katex/")) {
      const file = join(katexDist, path.slice("/katex/".length));
      if (file.startsWith(katexDist + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    }
    const file = join(output, path.slice(1));
    if (file.startsWith(output + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    response.setHeader("Content-Type", "text/html"); response.end('<link rel="stylesheet" href="/prosemirror-check.css"><script type="module" src="/prosemirror-check.js"></script>' + (desktopTrial && (path === '/' || path === '/index.html') ? '<script type="module">' + desktopTrial.script + '</script>' : ''));
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  if (process.env.LIBREPAPER_PM_DESKTOP_LINUX === "1") {
    desktopTrial = await createDesktopLinuxTrial({ origin: `http://127.0.0.1:${server.address().port}/?visual=v1` });
    await desktopTrial.run();
  } else if (process.env.LIBREPAPER_PM_NATIVE_WEBKIT === "1") {
    process.env.LIBREPAPER_PM_ORIGIN = `http://127.0.0.1:${server.address().port}/?visual=v1`;
    await import("../../../tools/pm/native-webkit.mjs");
  } else {
    const engineName = process.env.LIBREPAPER_PM_PLATFORM || "chromium";
    const engine = { chromium, firefox, webkit }[engineName];
    assert(engine, `Unknown LIBREPAPER_PM_PLATFORM: ${engineName}`);
    const nativeIme = process.env.LIBREPAPER_PM_NATIVE_IME === "1";
    const orca = process.env.LIBREPAPER_PM_ORCA === "1";
    const nativeX11 = nativeIme || orca;
    assert(!nativeX11 || engineName === "chromium", "Native IME and Orca trials require Chromium");
    assert(!nativeX11 || !process.env.LIBREPAPER_PM_WS, "Native IME and Orca trials launch their own headed X11 Chromium");
    if (nativeX11) {
      assert(process.env.DISPLAY, "Native trials require an isolated X11 DISPLAY");
      assert.match(process.env.XAUTHORITY ?? "", /\/librepaper-x11\.[^/]+\/Xauthority$/, "Use a private X11 launcher");
    }
    browser = process.env.LIBREPAPER_PM_WS ? await engine.connect(process.env.LIBREPAPER_PM_WS) : await engine.launch({
      ...(engineName === "chromium" ? { executablePath: requireChromiumExecutable() } : {}),
      headless: !nativeX11,
      ...(nativeX11 ? { args: ["--ozone-platform=x11", "--gtk-version=3", ...(orca ? ["--force-renderer-accessibility"] : [])] } : {}),
    });
    const page = await browser.newPage({ ignoreHTTPSErrors: Boolean(lateLayoutMirror) });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => { console.error(error); errors.push(error.message); });
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    const v2 = process.env.LIBREPAPER_PM_V2 === "1";
    const legacy = !v2 && (nativeX11 || !(exploreV2 || process.env.LIBREPAPER_PM_V2_WRITING
      || process.env.LIBREPAPER_PM_V2_FUZZ === "1" || process.env.LIBREPAPER_PM_V2_BENCH === "1"));
    if (legacy && !nativeX11) {
      await page.goto(origin);
      await page.evaluate(() => window.mountPaper("markdown"));
      await page.locator(".pm-paper .pmv2-content").waitFor({ state: "visible" });
    }
    await page.goto(legacy ? `${origin}/?visual=v1` : origin);
    if (engineName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${address.port}` });
    // Opt-in section 8 harness: set LIBREPAPER_PM_PERF=1 and optionally
    // LIBREPAPER_PM_PERF_FORMATS / LIBREPAPER_PM_PERF_WORKLOADS to comma lists.
    if (exploreV2) await checkV2Explore(page, process.env.LIBREPAPER_PM_V2_EXPLORE_SCREENSHOTS);
    else if (process.env.LIBREPAPER_PM_V2_WRITING) {
      const root = process.env.LIBREPAPER_PM_V2_WRITING;
      await checkWriting(page, root); await checkStructure(page, root); await checkWritingPeers(page, root);
    } else if (process.env.LIBREPAPER_PM_V2_FUZZ === "1") await checkV2PeerFuzz(page);
    else if (process.env.LIBREPAPER_PM_V2_BENCH === "1") await checkV2AppBench(page);
    else if (nativeIme) await checkNativeIme(page);
    else if (orca) await checkOrca(page);
    else if (v2) { await checkV2TableNavigation(page); await checkV2Org(page); await checkV2Outputs(page); await checkV2Recovery(page); await checkV2Preview(page); await checkV2Lists(page); await checkV2Citation(page); await checkV2Display(page); await checkV2Annotations(page); await checkV2Styles(page); await checkV2Search(page); await checkV2CopySource(page); await checkV2Bridge(page); await checkV2Figure(page); await checkV2FigureTex(page); await checkV2Vim(page); await checkV2PeerReview(page); await checkV2Review(page); await checkV2Peers(page);
      if (engineName === "chromium") await checkV2Touch(page);
    }
    else if (process.env.LIBREPAPER_PM_CONCURRENT_PEER === "1") await checkConcurrentPeer(page);
    else if (process.env.LIBREPAPER_PM_MATH_LAYOUT === "1") await checkMathLayout(page);
    else if (process.env.LIBREPAPER_PM_PROOFING === "1") await checkProofing(page);
    else if (process.env.LIBREPAPER_PM_LATE_LAYOUT === "1") await checkLateLayout(page, {latexMirror: lateLayoutMirror?.latexUrl});
    else if (process.env.LIBREPAPER_PM_TEMPLATE_PROSE === "1") await checkTemplateProse(page);
    else if (process.env.LIBREPAPER_PM_SESSION_DRAFTS === "1") await checkSessionDraftRecovery(page);
    else if (process.env.LIBREPAPER_PM_HELDOUT_ONLY === "1") {
      await runHeldoutCases(page);
    } else if (process.env.LIBREPAPER_PM_INTERACTIONS === "1") {
      await runTitlePresentation(page);
      await runPunctuation(page);
      await runPreviewStyle(page);
      await runAccessibility(page);
      if (engineName === "chromium") await checkReadingOrder(page);
      if (engineName === "chromium") await checkContainers(page);
      if (engineName === "chromium") await checkHtmlDrop(page);
      await checkBoldClear(page);
      await checkQuartoSpace(page);
      await checkLatexItem(page);
      await checkLabel(page);
      await checkLeading(page);
      await checkEntity(page);
      await checkFixedEnter(page);
      await checkPercent(page);
      await checkStars(page);
      await checkTypfig(page);
      await checkTypstUrl(page);
      await checkMetaNames(page);
      await checkQuartoNested(page);
      if (engineName === "chromium") await checkRawTex(page);
      if (engineName === "chromium") await checkReferencesGrid(page);
      if (engineName === "chromium") await checkMarkdownFinal(page);
      if (engineName === "chromium") await checkTemplateProse(page);
      if (engineName === "chromium") await checkFinalBlocks(page);
      if (engineName === "chromium") await checkFinalCells(page);
      if (engineName === "chromium") await checkLatexFinal(page);
      if (engineName === "chromium") await checkStaleObject(page);
      if (engineName === "chromium") await checkGridComposition(page);
      await checkTypkeys(page);
      await checkTypstMiddleRow(page);
      if (engineName === "chromium") await checkRowGuard(page);
      if (engineName === "chromium") {
        await checkContainerBlank(page);
        await checkContainerCancellation(page);
      }
      if (engineName === "chromium") await checkPasteStyles(page);
      await checkInlineContract(page);
      await checkRotate(page);
      await checkHtmlTable(page);
      await checkLongtable(page);
      await checkEmptyRow(page);
      await checkEmptyParagraph(page);
      if (engineName === "chromium") await checkListSpaces(page);
      if (engineName === "chromium") await checkBlankToolbar(page);
      await checkThreepart(page);
      await checkSubfloat(page);
      await checkTableSpaces(page);
      await checkGridEditing(page);
      await checkBoxEditing(page);
      await runTouch(page);
      await runInteractionStability(page);
    } else if (process.env.LIBREPAPER_PM_PLATFORM_CASES === "1") {
      for (const name of ["latex", "typst", "markdown", "quarto"]) {
        await page.evaluate(name => window.mountPaper(name), name);
        const spec = samples[name];
        const paragraph = page.locator(".ProseMirror p").filter({ hasText: spec.phrase });
        await paragraph.click({ position: { x: 4, y: 8 } });
        await page.keyboard.press("End");
        await page.keyboard.type(" platform-edit");
        assert.equal(await page.evaluate(() => window.currentText()), spec.source.replace(spec.phrase, spec.phrase + " platform-edit"), `${engineName}/${name}: exact source mapping`);
        await page.keyboard.press("Control+z");
        assert.equal(await page.evaluate(() => window.currentText()), spec.source, `${engineName}/${name}: undo restores source`);
        assert(await page.evaluate(() => !!document.activeElement?.closest(".pm-paper")), `${engineName}/${name}: undo restores editor focus`);
        const editor = page.locator(".ProseMirror");
        await editor.evaluate(el => {
          el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
          el.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "é" }));
          el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "é" }));
          return new Promise(resolve => setTimeout(resolve, 0));
        });
        assert(await page.evaluate(() => window.caretAt("Editable", 3)));
        await page.keyboard.type("followup");
        await page.waitForFunction(() => window.currentText().includes("followup"));
        assert((await page.evaluate(() => window.currentText())).includes("Edifollowuptable"), `${engineName}/${name}: edit after composition`);
        console.log(`${engineName}/${name}: source mapping, undo, focus, composition follow-up`);
      }
      await run_a11ycheck(page);
      await runPunctuation(page);
      await runTitlePresentation(page);
    } else if (process.env.LIBREPAPER_PM_LONG_SESSION === "1") {
      const report = await checkLongSession(page, longSessionFilters());
      if (report.records.some(record => record.status !== "ok")) process.exitCode = 1;
    } else if (process.env.LIBREPAPER_PM_PERF === "1") {
      const report = await checkPerformance(page, performanceFilters());
      if (report.records.some(record => record.status !== "ok")) process.exitCode = 1;
    } else {
      await runEditorCases(page, engineName);
      await runHeldoutCases(page);
      for (const run of [run_a11ycheck, run_figcase, run_gridcase, run_vimcase, runFootnoteCases, runDeclarationCases]) await run(page);
    }
    assert.deepEqual(errors, []);
  }
} finally {
  if (lateLayoutMirror) {
    lateLayoutMirror.server.closeAllConnections();
    await new Promise(resolve => lateLayoutMirror.server.close(resolve));
    rmSync(lateLayoutMirror.tls, {recursive:true,force:true});
  }
  await desktopTrial?.close();
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  rmSync(temporary, {recursive:true,force:true});
}

async function runEditorCases(page, engineName) {
  for (const [name, spec] of Object.entries(samples)) {
    await page.evaluate(name => window.mountPaper(name), name);
    console.log(name);
    const paragraph = page.locator(".ProseMirror p").filter({hasText: spec.phrase});
    if (name === "quarto") {
      const image = page.locator(".ProseMirror figure img");
      await image.waitFor();
      assert.equal(await image.evaluate(img => img.style.width), "78%");
    }
    await paragraph.click({position: {x: 4, y: 8}});
    await page.keyboard.press("End");
    await page.keyboard.type(" Local edit.");
    const edited = spec.source.replace(spec.phrase, spec.phrase + " Local edit.");
    const caret = () => page.evaluate(() => document.querySelector(".pm-paper").pmEditor.state.selection.head);
    const beforeSwitch = await caret();
    assert.equal(await page.evaluate(() => window.currentText()), edited);
    await page.evaluate(() => window.switchSource(false));
    await page.locator(".cm-content").waitFor({state:"visible"});
    await page.evaluate(() => window.switchSource(true));
    await paragraph.waitFor();
    assert.equal(await caret(), beforeSwitch, name + " caret survives switching");
    await page.evaluate(() => window.remoteInsert("Remote ", window.currentText().indexOf("Editable")));
    await page.waitForFunction(() => document.querySelector(".ProseMirror")?.textContent.includes("Remote Editable"));
    assert.equal(await caret(), beforeSwitch + "Remote ".length, name + " caret follows remote insertion");
    await paragraph.click({position: {x: 4, y: 8}});
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), spec.source.replace("Editable","Remote Editable"));
  }
  for (const [name, original, changed, expected, keyboardOpen] of [
    ["latex", String.raw`\mystery[short]{opaque argument}`, String.raw`\mystery[short]{updated argument}`, String.raw`\documentclass{article}
\begin{document}
\section{Intro}
Editable LaTeX paragraph with \mystery[short]{updated argument} intact.
\end{document}`, false],
    ["typst", "#mystery(value: [opaque])", "#mystery(value: [updated])", "= Intro\n\nEditable Typst paragraph with #mystery(value: [updated]) intact.", true],
  ]) {
    await page.evaluate(name => window.mountPaper(name), name);
    const atom = page.locator(".ProseMirror .pm-raw-inline").filter({hasText: original});
    await atom.waitFor();
    if (keyboardOpen) { await atom.focus(); await page.keyboard.press("Enter"); }
    else await atom.click();
    const dialog = page.locator(".pm-object-editor");
    const source = dialog.locator("textarea");
    await source.waitFor();
    assert.equal(await source.inputValue(), original);
    await source.fill(changed);
    await dialog.locator("button").first().click();
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), samples[name].source);
  }
  for (const [name, spec] of Object.entries(commentCases)) {
    await page.evaluate(name => window.mountPaper(name, true), name);
    const editor = page.locator(".ProseMirror");
    await editor.waitFor();
    assert.equal(await page.evaluate(() => window.currentText()), spec.source);
    const rendered = await editor.innerText();
    assert.doesNotMatch(rendered, /inline note hidden from Visual|standalone note hidden from Visual/);

    // Mode changes must not project comments into the collaborative source or
    // discard them while the CodeMirror view is mounted and unmounted.
    await page.evaluate(() => window.switchSource(false));
    await page.locator(".cm-content").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), spec.source);
    await page.evaluate(() => window.switchSource(true));
    await editor.waitFor();

    assert.equal(await page.evaluate(() => window.caretAt("Alpha")), true);
    await page.keyboard.type("Edited ");
    const afterLeftEdit = spec.source.replace("Alpha", "Edited Alpha");
    await page.waitForTimeout(1100); // Separate the two undo groups.
    assert.equal(await page.evaluate(() => window.currentText()), afterLeftEdit, `${name} preserves inline and standalone comments after a left-side edit`);

    assert.equal(await page.evaluate(() => window.caretAt("beta")), true);
    await page.keyboard.type("New ");
    const afterAdjacentEdits = afterLeftEdit.replace("beta", "New beta");
    assert.equal(await page.evaluate(() => window.currentText()), afterAdjacentEdits, `${name} preserves exact native source around both edits`);

    await editor.click();
    await page.keyboard.press("Control+a");
    let copied;
    if (engineName === "webkit") copied = await readCopyEventText(page);
    else {
      await page.keyboard.press("Control+c");
      copied = await page.evaluate(() => navigator.clipboard.readText());
    }
    assert.doesNotMatch(copied, /inline note hidden from Visual|standalone note hidden from Visual|<!--|% inline note|\/\/ inline note/);
    assert.match(copied, /Edited Alpha/);
    assert.match(copied, /New beta/);

    await page.evaluate(() => window.switchSource(false));
    await page.locator(".cm-content").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), afterAdjacentEdits);
    await page.evaluate(() => window.switchSource(true));
    await editor.waitFor();
    await editor.click();
    assert.equal(await page.evaluate(() => window.caretAt("New beta", 4)), true);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), afterLeftEdit, `${name} undo reverses only the adjacent text edit`);
    assert.match(await page.evaluate(() => window.currentText()), /(?:% inline note|\/\/ inline note|<!-- inline note)/);
  }
  await page.setViewportSize({width: 720, height: 900});
  for (const [name, spec] of Object.entries(vimCases)) {
    await page.evaluate(name => window.mountPaper(name, false, "vim", true), name);
    const editor = page.locator(".ProseMirror");
    await editor.waitFor();

    // Count visible wrapped rows, not source blocks: a count advances two
    // rendered rows even though this fixture's prose is one source paragraph.
    assert.equal(await page.evaluate(() => window.caretAt("Visible-row navigation")), true);
    await page.keyboard.press("Escape");
    const rowBefore = await page.evaluate(() => window.visibleRowAtCaret());
    await page.keyboard.press("2");
    await page.keyboard.press("j");
    const rowAfter = await page.evaluate(() => window.visibleRowAtCaret());
    assert.equal(rowAfter.row, rowBefore.row + 2, `${name} Vim 2j advances two visible wrapped rows`);
    assert.equal(await page.evaluate(() => window.currentText()), spec.source, `${name} navigation leaves native source unchanged`);

    assert.equal(await page.evaluate(() => window.caretAt("same")), true);
    const firstSame = await page.evaluate(() => document.querySelector(".pm-paper").pmEditor.state.selection.head);
    await page.keyboard.press("Escape");
    await page.keyboard.press("w");
    assert.equal(await page.evaluate(() => window.wordAtCaret()), "same", `${name} Vim word motion distinguishes repeated words`);
    assert.equal(await page.evaluate(() => document.querySelector(".pm-paper").pmEditor.state.selection.head), firstSame + 5);

    assert.equal(await page.evaluate(() => window.caretAt("targetword")), true);
    await page.keyboard.press("Escape");
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    assert.equal(await page.evaluate(() => window.wordAtCaret()), name === "quarto" ? "Vim" : "Navigation", `${name} gg reaches the first visible title or heading`);
    await page.keyboard.press("Shift+G");
    assert.equal(await page.evaluate(() => window.wordAtCaret()), "endingtoken", `${name} G reaches the final visible text`);

    assert.equal(await page.evaluate(() => window.caretAt("targetword")), true);
    await page.keyboard.press("Escape");
    for (const key of ["c", "i", "w"]) await page.keyboard.press(key);
    await page.keyboard.type("changedword");
    await page.keyboard.press("Escape");
    const changed = spec.source.replace("targetword", "changedword");
    assert.equal(await page.evaluate(() => window.currentText()), changed, `${name} ciw edits only the selected word and preserves its mark`);
    await page.keyboard.press("u");
    assert.equal(await page.evaluate(() => window.currentText()), spec.source, `${name} Vim undo restores the exact source`);

    // Search should count every occurrence and move among repeated words in
    // document order, independently of Vim's normal-mode word motions.
    await page.keyboard.press("Control+f");
    const search = page.locator("[data-pm-search]");
    await search.waitFor({state: "visible"});
    await search.fill("same");
    await page.waitForFunction(() => /3/.test(document.querySelector("[data-pm-search-status]")?.textContent || ""));
    const firstMatch = await page.evaluate(() => window.selectionRange());
    await page.locator("[data-pm-search-next]").click();
    const secondMatch = await page.evaluate(() => window.selectionRange());
    assert.notDeepEqual(secondMatch, firstMatch, `${name} search next selects the next repeated word`);
    await page.locator("[data-pm-search-previous]").click();
    assert.deepEqual(await page.evaluate(() => window.selectionRange()), firstMatch, `${name} search previous returns to the prior repeated word`);
    assert.equal(await page.evaluate(() => window.currentText()), spec.source, `${name} search leaves native source unchanged`);
  }

  for (const [name, spec] of Object.entries(commentCases)) {
    await page.evaluate(name => window.mountPaper(name, true), name);
    const editor = page.locator(".ProseMirror");
    await editor.waitFor();
    await editor.click();
    await page.keyboard.press("Control+f");
    const search = page.locator("[data-pm-search]");
    const status = page.locator("[data-pm-search-status]");
    await search.waitFor({state: "visible"});
    await search.fill("hidden from Visual");
    await page.waitForFunction(() => /no matches/i.test(document.querySelector("[data-pm-search-status]")?.textContent || ""));
    assert.match(await status.innerText(), /no matches/i, `${name} search excludes hidden native comments`);
    await search.fill("Alpha");
    await page.waitForFunction(() => {
      const value = document.querySelector("[data-pm-search-status]")?.textContent || "";
      return value.length > 0 && !/no matches/i.test(value);
    });
    assert.equal(await page.evaluate(() => window.currentText()), spec.source, `${name} search does not alter source`);
  }
  await checkParagraphs(page);
  await checkCitationInsertion(page);
  await checkReview(page);
  await checkVimObjects(page);
  await checkTables(page);
  await checkFrontmatter(page);
  await checkTypstRepro(page);
  await checkBibliography(page);
  await checkToolbarFormatting(page);
  await checkBlockDeletion(page);
  await checkEditedDeletion(page);
  await checkQuartoCells(page);
  await checkPandocStyles(page);
  await checkFrameControls(page);
  await checkFigureGallery(page);
  await checkTypstFigureShapes(page);
  await checkDialogDraftRecovery(page);
  await checkSessionDraftRecovery(page);
  await checkPortableComposition(page);
  if (engineName === "chromium") await checkImeComposition(page);
  else console.log(engineName, "CDP composition test requires Chromium");
  await checkListEnter(page);
  await checkHiddenComments(page);
  await checkUnicodeSearch(page);
  await checkUnicodeLanding(page);
  await checkUnicodeVim(page);
  await checkClipboard(page, {nativeRead: engineName !== "webkit"});
  await checkPeerReview(page);
  await checkLinkedNavigation(page);
  await checkHiddenLanguageMode(page);
}
