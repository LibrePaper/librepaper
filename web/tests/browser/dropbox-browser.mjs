// Browser acceptance for the Dropbox panel's folder selection, preview
// decisions, and applied import against a mocked LibrePaper project API.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-dropbox-browser-"));
const entry = join(temp, "entry.js"), out = join(temp, "build");
let server, tab;
try {
  writeFileSync(entry, `
    import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
    import Dropbox from ${JSON.stringify(join(root, "web/src/components/reader/Dropbox.svelte"))};
    import { contentHash } from ${JSON.stringify(join(root, "web/src/lib/dropbox/api.js"))};
    import { mount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
    window.testErrors = [];
    addEventListener('error', event => window.testErrors.push(event.message));
    addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
    window.projectChanges = [];
    window.remoteUploads = [];
    window.expireRemote = false;
    window.remoteFiles = ['Archive','Books','Conference notes','Data','Figures','Grants','Literature','Projects','Teaching','Templates'].map(name=>({'.tag':'folder',name,path_display:'/'+name}));
    window.folderFailures = 1;
    window.nestedFiles = [
      {'.tag':'file',name:'remote.md',path_display:'/Projects/Nested/remote.md',rev:'remote-rev',content_hash:''},
      {'.tag':'file',name:'conflict.md',path_display:'/Projects/Nested/conflict.md',rev:'conflict-rev',content_hash:'conflict-hash'}
    ];
    const remoteBytes = new TextEncoder().encode('remote content');
    window.remoteHash = await contentHash(remoteBytes);
    window.nestedFiles[0].content_hash = window.remoteHash;
    const localFiles = Object.fromEntries(Array.from({length:12},(_,index)=>['local-'+String(index).padStart(2,'0')+'.md',{kind:'text'}]));
    localFiles['conflict.md']={kind:'text'};
    const localTexts = Object.fromEntries(Object.keys(localFiles).map(path=>[path,path==='conflict.md'?'local version':'content for '+path]));
    window.localSnapshot = { tree:{files:localFiles}, texts:localTexts, retained:{} };
    window.projectReads = 0;
    const nativeFetch = fetch.bind(globalThis);
    globalThis.fetch = async (url, init={}) => {
      const path = String(url);
      const json = (value, status=200) => new Response(JSON.stringify(value), {status,headers:{'content-type':'application/json'}});
      if (path === 'https://api.dropboxapi.com/oauth2/token') return json({access_token:'fake-token',expires_in:3600});
      if (path === 'https://api.dropboxapi.com/2/auth/token/revoke') return new Response(null,{status:200});
      if (path === 'https://api.dropboxapi.com/2/users/get_current_account') return json({account_id:'db-user',email:'researcher@example.org'});
      if (path === 'https://api.dropboxapi.com/2/files/list_folder') {
        const args=JSON.parse(init.body);
        if (window.folderMissing && args.path==='/Projects/Nested') return json({error:{'.tag':'path',path:{'.tag':'not_found'}}},409);
        if (window.expireRemote) return json({error:{'.tag':'invalid_access_token'}},401);
        if (window.folderFailures-- > 0) return json({error:{'.tag':'temporary'}},503);
        return json({entries:args.path==='/Projects/Nested' ? window.nestedFiles : args.path==='/Projects' ? [{'.tag':'folder',name:'Nested',path_display:'/Projects/Nested'}] : window.remoteFiles, has_more:false});
      }
      if (path === 'https://content.dropboxapi.com/2/files/upload') {
        const arg=JSON.parse(init.headers['Dropbox-API-Arg']);
        window.remoteUploads.push({arg,bytes:[...new Uint8Array(init.body)]});
        const name=arg.path.split('/').at(-1);
        const hash=await contentHash(new Uint8Array(init.body));
        if(!window.nestedFiles.some(file=>file.path_display===arg.path)) window.nestedFiles.push({'.tag':'file',name,path_display:arg.path,rev:'new-rev',content_hash:hash});
        return json({rev:'new-rev',content_hash:hash});
      }
      if (path.includes('/files/download')) {
        const conflict = JSON.parse(init.headers['Dropbox-API-Arg']).path.endsWith('conflict.md');
        return new Response(new TextEncoder().encode('remote content'), {headers:{'Dropbox-API-Result':JSON.stringify({rev:conflict?'conflict-rev':'remote-rev'})}});
      }
      if (path === '/api/config') return json({text_extensions:['.md'],asset_extensions:[]});
      if (path === '/api/documents/paper/project?unsuggested=1') { window.projectReads++; return json(window.localSnapshot); }
      if (path === '/api/documents/paper/source-change' && init.method === 'POST') {
        const body=JSON.parse(init.body); window.projectChanges.push(body);
        for(const file of body.change.create||[]) { window.localSnapshot.tree.files[file.path]={kind:'text'}; window.localSnapshot.texts[file.path]=file.text; }
        for(const patch of body.change.patches||[]) window.localSnapshot.texts[patch.path]=patch.replacement;
        return json({ok:true});
      }
      if (path === '/api/documents/paper') return json({title:'Dropbox test',created_at:'2026-01-01T00:00:00Z',role:'owner',source_format:'markdown',docs_origin:location.origin});
      return nativeFetch(url, init);
    };
    const NativeBroadcastChannel = window.BroadcastChannel;
    window.open = () => {
      const popup = {closed:false, close(){this.closed=true}, location:{assign(url){
        const state = new URL(url).searchParams.get('state');
        setTimeout(() => { const channel=new NativeBroadcastChannel('librepaper-dropbox:'+state); channel.postMessage({type:'librepaper-dropbox-oauth',state,code:'fake-code'}); channel.close(); },20);
      }}};
      return popup;
    };
    mount(Dropbox, {target:document.body, props:{slug:'paper',configured:true}});
  `);
  await build({configFile:false,define:{'import.meta.env.VITE_DROPBOX_APP_KEY':JSON.stringify('test-key')},root:join(root,'web'),plugins:[tailwindcss(),svelte()],build:{outDir:out,emptyOutDir:true,minify:false,lib:{entry,formats:['es'],fileName:()=>'check.js',cssFileName:'check'}},logLevel:'error'});
  server=createServer((req,res)=>{
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    if(path==='/' ){res.setHeader('content-type','text/html');res.end('<!doctype html><html data-theme="librepaper"><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}.dropbox-panel{height:100vh}</style><link rel="stylesheet" href="/check.css"></head><body><script type="module" src="/check.js"></script></body></html>');return;}
    try {res.setHeader('content-type',path.endsWith('.css')?'text/css; charset=utf-8':'text/javascript');res.end(readFileSync(join(out,path.slice(1))));}
    catch {res.statusCode=404;res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  tab=await browser('chromium',join(temp,'profile'),26000+Math.floor(Math.random()*1000));
  await tab.resize(1100,850); await tab.navigate(`http://127.0.0.1:${server.address().port}/`);
  const q = expression => tab.evaluate(expression);
  const clickText = async label => {
    await until(`button or menu item ${label}`,()=>q(`[...document.querySelectorAll('button,[role="menuitem"]')].some(item=>item.textContent.trim()===${JSON.stringify(label)})`));
    await q(`[...document.querySelectorAll('button,[role="menuitem"]')].find(item=>item.textContent.trim()===${JSON.stringify(label)}).click()`);
  };
  const clickOpenDialogText = label => q(`[...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find(button=>button.textContent.trim()===${JSON.stringify(label)}).click()`);
  const openConnectionMenu = async () => {
    await q(`(() => { const button=document.querySelector('button[aria-label="Manage connection"]'); button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'})); button.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerType:'mouse'})); button.click(); })()`);
    await until('connection menu opened',()=>q('[...document.querySelectorAll("[role=menuitem]")].some(item=>item.textContent.includes("Change"))'));
  };
  const openBulk = async () => {
    await q(`(() => { const button=document.querySelector('button[aria-label="Bulk actions"]'); button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'})); button.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerType:'mouse'})); button.click(); })()`);
    await until('bulk menu opened',()=>q('Boolean(document.querySelector("[role=menuitem]"))'));
  };
  await until('Dropbox panel',()=>q('Boolean(document.querySelector("section[aria-label=Dropbox]"))'));
  await clickText('Connect Dropbox');
  await until('folder picker modal',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'));
  await until('folder load error',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open] [role=alert]"))'));
  assert.equal(await q('[...document.querySelectorAll(\'[role="dialog"][data-state="open"] button\')].find(button=>button.textContent.trim()==="Use this folder").disabled'),true,'folder errors cannot be confirmed');
  await clickText('Retry');
  await until('folder picker retry',()=>q('[...document.querySelectorAll(\'[role="dialog"][data-state="open"] button\')].some(button=>button.textContent.trim()==="Projects")'));
  assert.deepEqual(await q('[...document.querySelectorAll(".breadcrumbs button")].map(button=>button.textContent.trim())'),['Dropbox root']);
  await q(`(() => { const filter=document.querySelector('.folder-filter input'); filter.value='proJ'; filter.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  assert.equal(await q('document.querySelectorAll(".folder-list li").length'),1,'filter narrows the current directory');
  await clickOpenDialogText('Projects');
  await until('Projects contents',()=>q('document.querySelector(".folder-list")?.textContent.includes("Nested")'));
  await clickOpenDialogText('Nested');
  await until('nested folder breadcrumb',()=>q('[...document.querySelectorAll(".breadcrumbs button")].map(button=>button.textContent.trim()).join(",")==="Dropbox root,Projects,Nested"'));
  await clickText('Dropbox root');
  await until('folder root returned',()=>q('[...document.querySelectorAll(".breadcrumbs button")].length===1 && [...document.querySelectorAll(\'[role="dialog"][data-state="open"] button\')].some(button=>button.textContent.trim()==="Projects")'));
  await clickOpenDialogText('Projects');
  await until('Projects contents',()=>q('document.querySelector(".folder-list")?.textContent.includes("Nested")'));
  await clickOpenDialogText('Nested');
  await until('nested folder selected',()=>q('[...document.querySelectorAll(".breadcrumbs button")].map(button=>button.textContent.trim()).join(",")==="Dropbox root,Projects,Nested"'));
  await clickOpenDialogText('Use this folder');
  await until('automatic folder preview',()=>q('document.querySelectorAll(".dropbox-changes li").length===14'));
  assert.equal(await q('document.querySelectorAll("[role=tab]").length'),0,'connected sidebar has no separate tabs');
  assert.equal(await q('document.querySelector(".dropbox-sync-context")?.textContent.includes("Connected")'),false,'healthy state has no permanent Connected status');
  assert.equal(await q('document.querySelector(".dropbox-sync-context")?.textContent.includes("researcher@example.org")'),true,'account email is shown as compact context');
  assert.equal(await q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Reconnect Dropbox")'),false,'healthy connection has no reconnect action');
  assert.equal(await q('document.querySelector(".dropbox-changes .path").textContent.trim()'),'conflict.md','conflicts appear before ordinary changes');
  await q(`(() => { const select=document.querySelector('select[id="dropbox-action-conflict.md"]'); select.value='skip'; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await openConnectionMenu();
  assert.equal(await q('[...document.querySelectorAll("[role=menuitem]")].some(item=>item.textContent.includes("Reconnect"))'),false,'healthy connections need no reconnect action');
  await clickText('Change folder…');
  await until('change folder modal',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open] .breadcrumbs"))'));
  assert.deepEqual(await q('[...document.querySelectorAll(".breadcrumbs button")].map(button=>button.textContent.trim())'),['Dropbox root','Projects','Nested']);
  await clickText('Dropbox root');
  await until('change folder navigation',()=>q('[...document.querySelectorAll(".breadcrumbs button")].length===1'));
  await clickOpenDialogText('Cancel');
  await until('folder picker cancelled',()=>q('!document.querySelector("[role=dialog][data-state=open]")'));
  assert.equal(await q('document.querySelector(".dropbox-sync-context .dropbox-folder-name")?.textContent.trim()'),'/Projects/Nested','cancel keeps the current folder');
  assert.equal(await q('document.querySelector(\'select[id="dropbox-action-conflict.md"]\').value'),'skip','cancel preserves the reviewed plan');
  await q(`(() => { const select=document.querySelector('select[id="dropbox-action-conflict.md"]'); select.selectedIndex=0; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await openConnectionMenu();
  await clickText('Disconnect Dropbox');
  await until('Dropbox disconnect confirmation',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'));
  assert.match(await q('document.querySelector("[role=dialog]").textContent'),/Dropbox/);
  await clickOpenDialogText('Disconnect Dropbox');
  await until('Dropbox disconnected',()=>q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Connect Dropbox")'));
  await clickText('Connect Dropbox');
  await until('automatic preview after reauthorization',()=>q('document.querySelectorAll(".dropbox-changes li").length===14'));
  assert.equal(await q('document.querySelector(".dropbox-sync-context .dropbox-folder-name")?.textContent.trim()'),'/Projects/Nested','folder is remembered when reauthorizing');
  const readsBeforeCheck=await q('window.projectReads');
  assert.equal(await q('document.querySelector(".dropbox-header button").getAttribute("aria-label")'),'Check for changes');
  await q('document.querySelector(".dropbox-header button").click()');
  await until('manual Check for changes refreshed preview',()=>q('window.projectReads>' + readsBeforeCheck + ' && !document.querySelector(".dropbox-loading")'));
  assert.equal(await q('window.projectChanges.length+window.remoteUploads.length'),0,'manual refresh makes no transfer');
  assert.equal(await q('document.querySelectorAll(".dropbox-changes li").length'),14);
  await q(`(() => { const select=document.querySelector('select[id="dropbox-action-conflict.md"]'); select.selectedIndex=0; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  assert.equal(await q('document.querySelector(".dropbox-apply").disabled'),true,'unresolved conflict blocks sync');
  assert.equal(await q('document.querySelector(\'select[id="dropbox-action-local-00.md"]\').value'),'export','local-only file defaults to Upload');
  assert.equal(await q('document.querySelector(\'select[id="dropbox-action-remote.md"]\').value'),'import','Dropbox-only file defaults to Download');
  await q('document.querySelector(".row-help").click()');
  await clickText('View text changes');
  await until('highlighted differences', () => q('Boolean(document.querySelector("del") && document.querySelector("ins"))'));
  await clickText('Close comparison');
  await q(`(() => { const select=document.querySelector('select[id="dropbox-action-conflict.md"]'); select.value='export'; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  assert.equal(await q('document.querySelector(".dropbox-apply").disabled'),false);
  await openBulk();
  await clickText('Skip all');
  assert.equal(await q('[...document.querySelectorAll(".dropbox-counts span")].some(span=>span.textContent.includes("14"))'),true,'bulk skip updates file counts');
  await openBulk();
  await clickText('Reset actions');
  assert.equal(await q('document.querySelector(\'select[id="dropbox-action-conflict.md"]\').selectedIndex'),0,'reset restores unresolved conflict');
  assert.equal(await q('document.querySelector(".dropbox-apply").disabled'),true);
  await q(`(() => { const select=document.querySelector('select[id="dropbox-action-conflict.md"]'); select.value='skip'; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  assert.equal(await q('document.querySelector(".dropbox-apply").textContent.includes("13")'),true,'sync button shows selected transfer count');
  await q('document.querySelector(".row-help").click()');
  await tab.resize(240,460);
  assert.equal(await q('document.querySelector(".dropbox-changes").scrollWidth <= document.querySelector(".dropbox-changes").clientWidth'),true,'file actions fit a narrow sidebar');
  const footerTop=await q('document.querySelector(".dropbox-footer").getBoundingClientRect().top');
  await q('document.querySelector(".dropbox-changes").scrollTo(0,document.querySelector(".dropbox-changes").scrollHeight)');
  assert.equal(await q('document.querySelector(".dropbox-changes").scrollHeight>document.querySelector(".dropbox-changes").clientHeight'),true,'long change list scrolls within the sidebar');
  assert.equal(await q('Math.abs(document.querySelector(".dropbox-footer").getBoundingClientRect().top-' + footerTop + ')<1'),true,'sync footer stays stationary while list scrolls');
  await q('document.querySelector(".dropbox-apply").click()');
  await until('successful transfer and refreshed preview',()=>q('window.projectChanges.length===1 && window.remoteUploads.length===12 && document.querySelectorAll(".dropbox-changes li").length===1'));
  assert.equal(await q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'),false,'ordinary sync has no routine confirmation');
  assert.equal(await q('document.querySelector(".dropbox-changes .path").textContent.trim()'),'conflict.md','skipped conflict remains visible after successful transfers');
  await q('window.nestedFiles=window.nestedFiles.filter(file=>!file.path_display.endsWith("/remote.md"))');
  const writesBeforeDelete=await q('window.projectChanges.length');
  await q('document.querySelector(".dropbox-header button").click()');
  await until('remote deletion found',()=>q('[...document.querySelectorAll(".dropbox-changes .path")].some(path=>path.textContent.trim()==="remote.md")'));
  assert.equal(await q('document.querySelector(".dropbox-apply").disabled'),true,'unresolved remote deletion blocks sync');
  await q(`(() => { const select=document.querySelector('select[id="dropbox-action-remote.md"]'); select.value='deleteLocal'; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  assert.equal(await q('document.querySelector(".dropbox-apply").textContent.includes("1")'),true,'only the selected deletion remains active');
  await q('document.querySelector(".dropbox-apply").click()');
  await until('deletion confirmation',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'));
  assert.match(await q('document.querySelector("[role=dialog][data-state=open]").textContent'),/Delete 1 file from LibrePaper/);
  await q('[...document.querySelectorAll("[role=dialog][data-state=open] button")].find(button=>button.textContent.trim()==="Cancel").click()');
  assert.equal(await q('window.projectChanges.length'),writesBeforeDelete,'cancelled deletion does not write project changes');
  assert.equal(await q('window.remoteUploads.length'),12,'cancelled deletion does not write Dropbox changes');
  await q('window.expireRemote=true');
  await q('document.querySelector(".dropbox-header button").click()');
  await until('expired Dropbox session',()=>q('Boolean(document.querySelector("[role=alert]")?.textContent.toLowerCase().includes("expired"))'));
  assert.equal(await q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Reconnect Dropbox")'),true,'expired session offers contextual reconnect');
  assert.equal(await q('!document.querySelector(".dropbox-apply") || document.querySelector(".dropbox-apply").disabled'),true,'expired preview cannot be applied');
  await q(`(() => {
    window.expireRemote=false;
    window.localSnapshot.texts['conflict.md']='remote content';
    const remotePath='/Projects/Nested/remote.md';
    if(!window.nestedFiles.some(file=>file.path_display===remotePath)) window.nestedFiles.push({'.tag':'file',name:'remote.md',path_display:remotePath,rev:'remote-rev',content_hash:window.remoteHash});
    const conflict=window.nestedFiles.find(file=>file.path_display.endsWith('/conflict.md'));
    conflict.content_hash=window.remoteHash;
  })()`);
  await clickText('Reconnect Dropbox');
  await until('up-to-date Dropbox preview',()=>q('Boolean(document.querySelector(".dropbox-empty")) && !document.querySelector(".dropbox-loading")'));
  assert.equal(await q('document.querySelectorAll(".dropbox-changes").length'),0,'up-to-date project has no change list');
  assert.equal(await q('document.querySelectorAll(".dropbox-footer").length'),0,'up-to-date project has no sync footer');
  assert.equal(await q('document.querySelector(".dropbox-header button").getAttribute("aria-label")'),'Check for changes','refresh remains available while up to date');
  await q('window.folderMissing=true');
  await q('document.querySelector(".dropbox-header button").click()');
  await until('missing folder recovery',()=>q('[...document.querySelectorAll(".dropbox-panel button")].some(item=>item.textContent.trim()==="Change folder")'));
  await clickText('Change folder');
  await until('folder picker returns to root',()=>q('document.querySelector(".breadcrumbs [aria-current]")?.textContent.trim()==="Dropbox root"'));
  await clickOpenDialogText('Cancel');
  assert.deepEqual(await q('window.testErrors'),[]);
  console.log('dropbox-browser: OAuth, remembered folder, reviewed transfers, refresh, and compact sidebar passed');
} finally { await tab?.close(); server?.close(); removeTemporary(temp); }
