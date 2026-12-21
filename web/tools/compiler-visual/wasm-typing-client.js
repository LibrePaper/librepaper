import { surface } from '../../src/lib/compiler-visual/surface.js';
import { validate, snapshot } from '../../src/lib/compiler-visual/contract.js';
import { latexNodes } from '../../src/lib/compiler-visual/latex-nodes.js';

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
