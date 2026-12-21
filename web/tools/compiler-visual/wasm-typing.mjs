// DIST=./dist EDITS=100 node web/tools/compiler-visual/wasm-typing.mjs
import { build } from 'vite';
import { chromium } from 'playwright-core';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname } from 'node:path';
import { execFileSync } from 'node:child_process';
const root=resolve(import.meta.dirname,'../..');
if (!process.env.DIST) throw Error('Set DIST to the instrumented LaTeXML build directory');
const dist = resolve(process.env.DIST);
const workerPath = process.env.WORKER || resolve(dist, 'latexml-worker.js');
const bundle=await build({root,configFile:false,publicDir:false,logLevel:'warn',build:{write:false,target:'es2022',minify:false,rollupOptions:{input:resolve(import.meta.dirname,'wasm-typing-client.js'),preserveEntrySignatures:'strict',output:{entryFileNames:'client.js'}}}});
const assets=new Map([bundle].flat().flatMap(b=>b.output).map(x=>['/'+x.fileName,x.type==='chunk'?x.code:x.source]));
const worker=await readFile(workerPath,'utf8')+`\nconst originalPost=self.postMessage.bind(self);self.postMessage=function(message,transfer){if(message.cmd==='compile'){message.memory={linearBytes:moduleInstance.HEAPU8.byteLength,snapshotBytes:warmState?Array.from(warmState.snapshot.pages.values()).reduce((n,p)=>n+p.byteLength,0):0};}originalPost(message,transfer||[]);};`;
const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path==='/')return res.end('<!doctype html><body></body>');res.setHeader('Content-Type',path.endsWith('.wasm')?'application/wasm':'text/javascript');if(path==='/bench-worker.js')return res.end(worker);if(assets.has(path))return res.end(assets.get(path));if(path.includes('..'))return res.writeHead(403).end();res.end(await readFile(resolve(dist,'.'+path)));}catch{res.writeHead(404).end();}});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM||execFileSync('which',['chromium'],{encoding:'utf8'}).trim()});
 const page=await browser.newPage({serviceWorkers:'block'});const origin='http://127.0.0.1:'+server.address().port;await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());await page.goto(origin);
 const demo=await readFile(resolve(import.meta.dirname,'oxide/demo.tex'),'utf8');
 const tutorial={};const dir=resolve(root,'../docs/examples/tutorial-latex');for(const p of await readdir(dir,{recursive:true}))if(/\.(tex|bib|sty|cls)$/.test(p))tutorial[p]=await readFile(resolve(dir,p),'utf8');
 const unicode={name:'unicode-crlf',target:'coastal Unicode',project:{main:'unicode.tex',texts:{'unicode.tex':'\\documentclass{article}\r\n\\begin{document}\r\nAstral 😀 coastal Unicode café.\r\n\\end{document}\r\n'}}};
 const cases=[unicode,...['Hello world','Measurement methods','Southern coast'].map(target=>({name:'demo:'+target,target,project:{main:'demo.tex',texts:{'demo.tex':demo}}})),{name:'tutorial',target:'Welcome to LibrePaper',project:{main:'librepaper.tex',texts:tutorial}},{name:'generated-10k',target:'Welcome to LibrePaper',project:{main:'main.tex',texts:{'main.tex':'\\documentclass{article}\n\\begin{document}\nWelcome to LibrePaper.\n\n'+('word '.repeat(100)+'\n\n').repeat(100)+'\\end{document}'}}}];
 for(const item of cases){try{console.log(JSON.stringify({name:item.name,...await page.evaluate(async args=>(await import('/client.js')).measure(args),{...item,edits:Number(process.env.EDITS||100)})}));}catch(error){console.log(JSON.stringify({name:item.name,error:String(error)}));process.exitCode=1;}}
}finally{await browser?.close();server.closeAllConnections();server.close();}
