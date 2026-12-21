import { surface } from '../../src/lib/compiler-visual/surface.js';
import { validate, snapshot } from '../../src/lib/compiler-visual/contract.js';
const scalarBytes = cp => cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
function utf8Length(text) {
  if (!/[^\x00-\x7f]/.test(text)) return text.length;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i);
    bytes += scalarBytes(cp);
    if (cp > 0xffff) i++;
  }
  return bytes;
}
const origins = { Literal: "literal", MacroArgument: "argument", MacroDefinition: "definition",
  Generated: "generated", Transformed: "transformed", Unknown: "unknown" };

export function latexNodes(rows, files, texts, directory) {
  // Lines retain any CR before LF. Index only scalar boundaries in UTF-8.
  const index = new Map();
  function location(loc) {
    if (!loc || typeof loc.file !== "string") return;
    const name = loc.file.startsWith(directory + "/") ? loc.file.slice(directory.length + 1) : loc.file.replace(/^\.\//, "");
    const file = files.indexOf(name);
    if (file < 0 || ![loc.line, loc.start, loc.end].every(Number.isInteger) ||
        loc.line < 1 || loc.start < 1 || loc.end <= loc.start) return;
    if (!index.has(file)) {
      let byte = 0;
      index.set(file, texts[name].split("\n").map(text => {
        const line = { text, byte };
        byte += utf8Length(text) + 1;
        return line;
      }));
    }
    const line = index.get(file)[loc.line - 1];
    if (!line) return;
    if (!line.offsets) {
      line.offsets = [line.byte];
      for (let i = 0; i < line.text.length; i++) {
        const cp = line.text.codePointAt(i);
        line.offsets.push(line.offsets.at(-1) + scalarBytes(cp));
        if (cp > 0xffff) i++;
      }
    }
    if (loc.end > line.offsets.length) return;
    return { file, range: [line.offsets[loc.start - 1], line.offsets[loc.end - 1]] };
  }
  return rows.map(({ root, path, text, runs }) => ({ root, path, text,
    runs: runs.map(r => ({ output: [r.start, r.end], origin: origins[r.origin] ?? "unknown",
      source: location(r.source), invocation: r.invocation == null ? undefined : (location(r.invocation) ?? {}) })) }));
}

export async function measure({project,target,edits}) {
 const worker=new Worker('/bench-worker.js'); let pending;
 await new Promise((ok,no)=>{worker.onmessage=e=>e.data.result==='ok'?ok():no(Error(JSON.stringify(e.data)));worker.onerror=no;});
 worker.onmessage=e=>{if(e.data.cmd!=='resolver')pending?.(e.data);};
 const call=m=>new Promise(ok=>{pending=ok;worker.postMessage(m);});
 const {main,texts}=project; let at=texts[main].indexOf(target)+3;
 if(at<3)throw Error('Missing target');
 let expected=texts[main];const rows=[];
 const editor=surface(document.body,{onEdit({file,from,to,insert}){if(file!==main||from!==at||to!==at||insert!=='x')throw Error('Wrong write');texts[main]=texts[main].slice(0,from)+insert+texts[main].slice(to);return true;}});
 try {for(let i=0;i<=edits+1;i++){
 let localMs=null;
 if(i>1){expected=expected.slice(0,at)+'x'+expected.slice(at);const t=performance.now();const {from,to}=editor.view.state.selection;if(!editor.edit(from,to,'x'))throw Error('Refused edit');localMs=performance.now()-t;if(texts[main]!==expected)throw Error('Wrong source');at++;}
 for(const [url,src]of Object.entries(texts))await call({cmd:'writefile',url,src});worker.postMessage({cmd:'setmainfile',url:main});
 const t=performance.now();const reply=await call({cmd:'compilelatex',warm:i>0});const compiled=performance.now();
 if(reply.result!=='ok'||![0,1].includes(reply.status))throw Error(JSON.stringify(reply));
 if(typeof reply.provenance!=='string')throw Error('Patched worker provenance missing');
 const doc=new DOMParser().parseFromString(reply.html,'text/html');const parsed=performance.now();const files=Object.keys(texts);
 const map={version:1,snapshot:snapshot(project),files,nodes:latexNodes(JSON.parse(reply.provenance),files,texts,'/work')};
 const mapped=performance.now();const checked=validate(doc,map,project);const validated=performance.now();editor.reconcile(doc,checked.runs,project);const reconciled=performance.now();
 if(i===0&&!editor.selectSource(at))throw Error('Cannot select target');
 const selection=editor.getSelection();if(selection?.anchor!==at||selection.head!==at)throw Error('Lost caret');
 rows.push({i,compileMs:compiled-t,domParseMs:parsed-compiled,sidecarMappingMs:mapped-parsed,validationMs:validated-mapped,reconcileMs:reconciled-validated,validationReconcileMs:reconciled-compiled,localMs,stats:checked.stats,memory:reply.memory});
 }return {rows,wrongWrites:0};}finally{editor.destroy();worker.terminate();}
}
