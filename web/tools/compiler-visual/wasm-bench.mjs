// Local experiment only. DIST and WORKER select the instrumented build and adapter.
// DIST=./dist OUT=wasm.json RUNS=10 node wasm-bench.mjs project-dir ...
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, relative, extname } from 'node:path';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
if (!process.env.DIST) throw Error('Set DIST to the instrumented LaTeXML build directory');
const dist = resolve(process.env.DIST);
const worker = process.env.WORKER || resolve(dist, 'latexml-worker.js');
const runs = Number(process.env.RUNS || 10);
const fresh = Number(process.env.FRESH || runs);
if (!Number.isInteger(fresh) || fresh < 1) throw Error('FRESH must be positive');
if (!Number.isInteger(runs) || runs < 1 || !process.argv[2]) throw Error('Provide project directories and positive RUNS');
const instrumentation = `
const originalPost = self.postMessage.bind(self);
let memoryHighWater = 0;
let trialMetrics = {};
const snapshotOriginal = takeSnapshot;
takeSnapshot = function(heap) { const t=performance.now(); const result=snapshotOriginal(heap); trialMetrics.snapshotMs=(trialMetrics.snapshotMs||0)+performance.now()-t; trialMetrics.misses=(trialMetrics.misses||0)+1; return result; };
const restoreOriginal = restoreSnapshot;
restoreSnapshot = function(heap,snapshot) { const t=performance.now(); trialMetrics.beforeRestoreBytes=heap.byteLength; const result=restoreOriginal(heap,snapshot); trialMetrics.afterRestoreBytes=heap.byteLength; trialMetrics.restoreMs=(trialMetrics.restoreMs||0)+performance.now()-t; trialMetrics.hits=(trialMetrics.hits||0)+1; return result; };
const handlerOriginal=self.onmessage;
self.onmessage=function(event) { if(event.data.cmd==='compilelatex')trialMetrics={hits:0,misses:0,snapshotMs:0,restoreMs:0}; return handlerOriginal(event); };
self.postMessage = function(message, transfer) {
 if(message.cmd === 'compile') {
 memoryHighWater = Math.max(memoryHighWater, moduleInstance.HEAPU8.byteLength);
 message.bench = {...trialMetrics,memoryHighWater, memoryBytes:moduleInstance.HEAPU8.byteLength,
 snapshotBytes: warmState ? Array.from(warmState.snapshot.pages.values()).reduce((n,p)=>n+p.byteLength,0):0,
 snapshotLinearBytes:warmState?.snapshot.length ?? 0};
 }
 originalPost(message, transfer || []);
};`;
const server = createServer((req,res)=>{
 try {
 const path = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 if(path === '/') return res.end('<!doctype html>');
 const file = resolve(dist, '.'+path);
 if(!file.startsWith(dist+'/')) return res.writeHead(403).end();
 res.setHeader('Content-Type', extname(file)==='.js'?'text/javascript':extname(file)==='.wasm'?'application/wasm':'application/octet-stream');
 res.end(path==='/bench-worker.js'?readFileSync(worker,'utf8')+instrumentation:readFileSync(file));
 } catch {res.writeHead(404).end();}
});
function project(dir) {
 const texts={}, binaries={};
 function walk(d){ for(const e of readdirSync(d,{withFileTypes:true})){const p=join(d,e.name); if(e.isDirectory()&&!e.name.startsWith('.'))walk(p); else if(e.isFile()&&/\.(tex|sty|cls|bib|bbl|def|cfg|bst)$/.test(p))texts[relative(dir,p)]=readFileSync(p,'utf8'); else if(e.isFile()&&/\.(png|jpe?g|gif|pdf|svg)$/i.test(p))binaries[relative(dir,p)]=Array.from(readFileSync(p));}}
 walk(dir);
 const mains=Object.keys(texts).filter(p=>/\\documentclass/.test(texts[p])&&p.endsWith('.tex'));
 const main=mains.includes('main.tex')?'main.tex':mains.sort()[0];
 if(!main)throw Error('No documentclass: '+dir);
 return {name:dir,main,texts,binaries};
}
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try {
 browser=await chromium.launch({executablePath:process.env.BROWSER || execFileSync('which',['chromium'],{encoding:'utf8'}).trim(),args:['--disable-background-networking']});
 const cdp = process.env.MEMORY === '1' ? await browser.newBrowserCDPSession() : null;
 const context=await browser.newContext({serviceWorkers:'block'});
 const base=`http://127.0.0.1:${server.address().port}`;
 await context.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
 const page=await context.newPage();
 await page.exposeFunction('sampleMemory',async()=>{
 if(!cdp)return null;
 try { const {processInfo}=await cdp.send('SystemInfo.getProcessInfo');
 const renderers=processInfo.filter(p=>p.type==='renderer').map(p=>{
 try {const raw=readFileSync(`/proc/${p.id}/smaps_rollup`,'utf8');const kb=key=>Number(new RegExp('^'+key+':\\s+(\\d+)','m').exec(raw)?.[1]||0);return {pid:p.id,rssBytes:kb('Rss')*1024,privateBytes:(kb('Private_Clean')+kb('Private_Dirty')+kb('Private_Hugetlb'))*1024};} catch(error){return {pid:p.id,error:String(error)};}});
 return {renderers,privateBytes:renderers.reduce((n,p)=>n+(p.privateBytes||0),0),scope:'all browser renderer processes; sampled, not continuous peak'};
 }catch(error){return {error:String(error)};}
 });
 await page.goto(base);
 const projects=process.argv.slice(2).map(p=>project(resolve(p)));
 projects.push({name:'generated-10k-words',main:'main.tex',texts:{'main.tex':'\\documentclass{article}\n\\begin{document}\n'+('word '.repeat(100)+'\n\n').repeat(100)+'\\end{document}\n'}});
 const results=[];
 for(const data of projects) results.push(await page.evaluate(async ({data,runs,fresh,modes,debug})=>{
 const rows=[];
 const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
 async function open(){const w=new Worker('/bench-worker.js');let pending; const ready=new Promise((resolve,reject)=>{w.onmessage=e=>e.data.result==='ok'?resolve():reject(Error(JSON.stringify(e.data)));w.onerror=reject;});await ready;w.onmessage=e=>{if(e.data.cmd==='resolver')return;pending?.(e.data);};return {w,call:message=>new Promise(resolve=>{pending=resolve;w.postMessage(message);})};}
 const captures=new Map();let mismatch=null;
 for(const mode of modes){
 let engine;
 for(const i of [...Array.from({length:mode==='fresh'?Math.min(fresh,runs+1):runs+1},(_,i)=>i),runs+1,runs+2,runs+3]){
 const started=performance.now();
 if(!engine)engine=await open();
 let texts={...data.texts};
 const mutation=i===runs+1?'main-preamble':i===runs+3?'included-file':i===runs+2?'invalidation-reset':'body';
 texts[data.main]=texts[data.main].replace('\\end{document}',`\nBenchmark${i}.\n\\end{document}`);
 if(mutation==='main-preamble')texts[data.main]=texts[data.main].replace('\\begin{document}','\\newcommand{\\benchprobe}{changed}\n\\begin{document}');
 const included=Object.keys(texts).find(p=>p!==data.main&&p.endsWith('.tex'));
 const includeMarker='Includedbenchmarkchange.';
 if(mutation==='included-file'&&included)texts[included]+='\n '+includeMarker+'\n';
 for(const [url,bytes]of Object.entries(data.binaries||{}))await engine.call({cmd:'writefile',url,src:new Uint8Array(bytes)});
 for(const [url,src]of Object.entries(texts))await engine.call({cmd:'writefile',url,src});
 engine.w.postMessage({cmd:'setmainfile',url:data.main});
 const memoryBefore=await window.sampleMemory();
 const staged=performance.now();
 const reply=await engine.call({cmd:'compilelatex',warm:mode==='preamble'||mode==='full-then-preamble'&&i>0});
 const ended=performance.now();
 const memoryAfter=await window.sampleMemory();
 const marker=`Benchmark${i}.`;
 const renderedText=new DOMParser().parseFromString(reply.html||'', 'text/html').body.textContent;
 const visible=renderedText.includes(marker);
 const includeVisible=mutation==='included-file'&&included?renderedText.includes(includeMarker):null;
 let provenanceHasMarker=null,sourceRangeExact=null;
 function exactMarker(nodes){
 return nodes.some(node=>node.runs?.some(run=>{
 const loc=run.source;
 if(!loc || !Number.isInteger(loc.line)||!Number.isInteger(loc.start)||!Number.isInteger(loc.end)||loc.line<1||loc.start<1||loc.end<=loc.start)return false;
 const name=Object.keys(texts).find(name=>loc.file===name||loc.file==='./'+name||loc.file==='/work/'+name);
 if(!name)return false;
 const line=texts[name].split('\n')[loc.line-1];if(line==null)return false;
 const slice=Array.from(line).slice(loc.start-1,loc.end-1).join('');
 const output=new TextDecoder().decode(new TextEncoder().encode(node.text).slice(run.start,run.end));
 return slice===marker && output===marker;
 }));
 }
 if(reply.provenance != null) {const nodes=JSON.parse(reply.provenance); provenanceHasMarker=nodes.some(node=>typeof node.text==='string'&&node.text.includes(marker));sourceRangeExact=exactMarker(nodes);}
 const failures=[];
 if(reply.result!=='ok'||![0,1].includes(reply.status))failures.push('compile status failure');
 if(!visible)failures.push('HTML marker absent');
 if(provenanceHasMarker===false)failures.push('provenance marker absent');
 if(sourceRangeExact===false)failures.push('source range does not exactly map marker');
 if(includeVisible===false)failures.push('included text change absent');
 if(debug){const baseline=captures.get(i);if(mode==='fresh')captures.set(i,{html:reply.html,provenance:reply.provenance});else if(!mismatch&&baseline&&(baseline.html!==reply.html||baseline.provenance!==reply.provenance))mismatch={mode,i,cold:baseline,warm:{html:reply.html,provenance:reply.provenance}};}

 rows.push({mode,i,mutation,failures,sourceRangeExact,includeVisible,memoryBefore,memoryAfter,mutationAvailable:mutation!=='included-file'||Boolean(included),setupMs:staged-started,compileMs:ended-staged,totalMs:ended-started,visible,provenanceHasMarker,provenanceBytes:reply.provenance==null?null:new TextEncoder().encode(reply.provenance).length,provenanceHash:reply.provenance==null?null:await hash(reply.provenance),result:reply.result,status:reply.status,htmlHash:await hash(reply.html||''),sourcesHash:await hash(JSON.stringify(reply.sources??null)),log:reply.log,bench:reply.bench});
 if(mode==='fresh'){engine.w.terminate();engine=null;}
 }
 engine?.w.terminate();
 }
 for(const row of rows){const baseline=rows.find(r=>r.mode==='fresh'&&r.i===row.i);row.matchedBaseline=Boolean(baseline);row.htmlExact=baseline?baseline.htmlHash===row.htmlHash:null;row.sourcesExact=baseline?baseline.sourcesHash===row.sourcesHash:null;row.provenanceExact=baseline&&row.provenanceHash!=null?baseline.provenanceHash===row.provenanceHash:null;}
 return {name:data.name,rows,mismatch};
 },{data,runs,fresh,modes:process.env.MODES?.split(',')||['fresh','persistent-full','preamble','full-then-preamble'],debug:Boolean(process.env.DEBUG_DIR)}));
 if(process.env.DEBUG_DIR){mkdirSync(process.env.DEBUG_DIR,{recursive:true});for(const [i,result]of results.entries()){if(result.mismatch)writeFileSync(join(process.env.DEBUG_DIR,`mismatch-${i}.json`),JSON.stringify(result.mismatch,null,2));delete result.mismatch;}}
 if(results.some(result=>result.rows.some(row=>row.failures.length)))process.exitCode=1;
 writeFileSync(process.env.OUT||'compiler-visual-wasm.json',JSON.stringify(results,null,2));
} finally {await browser?.close();server.closeAllConnections();server.close();}
