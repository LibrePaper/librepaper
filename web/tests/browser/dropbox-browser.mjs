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
    import { mount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
    window.testErrors = [];
    addEventListener('error', event => window.testErrors.push(event.message));
    addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
    window.projectChanges = [];
    window.remoteUploads = [];
    window.remoteFiles = [{'.tag':'folder',name:'Nested',path_display:'/Projects/Nested'}];
    window.folderFailures = 1;
    window.localSnapshot = { tree:{files:{'local.md':{kind:'text'},'conflict.md':{kind:'text'}}}, texts:{'local.md':'local content','conflict.md':'local version'}, retained:{} };
    const nativeFetch = fetch.bind(globalThis);
    globalThis.fetch = async (url, init={}) => {
      const path = String(url);
      const json = (value, status=200) => new Response(JSON.stringify(value), {status,headers:{'content-type':'application/json'}});
      if (path === 'https://api.dropboxapi.com/oauth2/token') return json({access_token:'fake-token',expires_in:3600});
      if (path === 'https://api.dropboxapi.com/2/auth/token/revoke') return new Response(null,{status:200});
      if (path === 'https://api.dropboxapi.com/2/users/get_current_account') return json({account_id:'db-user'});
      if (path === 'https://api.dropboxapi.com/2/files/list_folder') {
        const args=JSON.parse(init.body);
        if (window.folderFailures-- > 0) return json({error:{'.tag':'temporary'}},503);
        return json({entries:args.path==='/Projects/Nested' ? [
          {'.tag':'file',name:'remote.md',path_display:'/Projects/Nested/remote.md',rev:'remote-rev',content_hash:'remote-hash'},
          {'.tag':'file',name:'conflict.md',path_display:'/Projects/Nested/conflict.md',rev:'conflict-rev',content_hash:'conflict-hash'}
        ] : window.remoteFiles, has_more:false});
      }
      if (path === 'https://content.dropboxapi.com/2/files/upload') {
        window.remoteUploads.push({arg:JSON.parse(init.headers['Dropbox-API-Arg']),bytes:[...new Uint8Array(init.body)]});
        return json({rev:'new-rev',content_hash:'new-hash'});
      }
      if (path.includes('/files/download')) {
        const conflict = JSON.parse(init.headers['Dropbox-API-Arg']).path.endsWith('conflict.md');
        return new Response(new TextEncoder().encode('remote content'), {headers:{'Dropbox-API-Result':JSON.stringify({rev:conflict?'conflict-rev':'remote-rev'})}});
      }
      if (path === '/api/config') return json({text_extensions:['.md'],asset_extensions:[]});
      if (path === '/api/documents/paper/project?unsuggested=1') return json(window.localSnapshot);
      if (path === '/api/documents/paper/source-change' && init.method === 'POST') {
        const body=JSON.parse(init.body); window.projectChanges.push(body); return json({ok:true});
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
  await build({configFile:false,define:{'import.meta.env.VITE_DROPBOX_APP_KEY':JSON.stringify('test-key')},root:join(root,'web'),plugins:[tailwindcss(),svelte()],build:{outDir:out,emptyOutDir:true,minify:false,lib:{entry,formats:['es'],fileName:()=>'check.js'}},logLevel:'error'});
  server=createServer((req,res)=>{
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    if(path==='/' ){res.setHeader('content-type','text/html');res.end('<!doctype html><html data-theme="librepaper"><head><link rel="stylesheet" href="/check.css"></head><body><script type="module" src="/check.js"></script></body></html>');return;}
    try {res.setHeader('content-type',path.endsWith('.css')?'text/css':'text/javascript');res.end(readFileSync(join(out,path.slice(1))));}
    catch {res.statusCode=404;res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  tab=await browser('chromium',join(temp,'profile'),26000+Math.floor(Math.random()*1000));
  await tab.resize(1100,850); await tab.navigate(`http://127.0.0.1:${server.address().port}/`);
  const q = expression => tab.evaluate(expression);
  const clickText = label => q(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()===${JSON.stringify(label)}).click()`);
  await until('Dropbox panel',()=>q('Boolean(document.querySelector("section[aria-label=Dropbox]"))'));
  await clickText('Connect Dropbox');
  await until('folder load error',()=>q('Boolean(document.querySelector(".dropbox-picker [role=alert]"))'));
  assert.equal(await q('document.querySelector(".dropbox-picker").textContent.includes("No folders here.")'),false);
  await clickText('Retry');
  await until('folder picker retry',()=>q('Boolean(document.querySelector(".dropbox-picker li"))'));
  await clickText('Nested'); await until('nested folder picker',()=>q('document.querySelector(".dropbox-picker p")?.textContent.includes("Nested")'));
  await clickText('Choose folder');
  assert.equal(await q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Reconnect Dropbox")'),false,
    'connected state does not show a reconnect button');
  await clickText('Disconnect');
  await until('Dropbox disconnected',()=>q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Connect Dropbox"')));
  await clickText('Connect Dropbox');
  await until('saved folder picker',()=>q('Boolean(document.querySelector(".dropbox-picker"))'));
  assert.equal(await q('document.querySelector(".dropbox-picker p")?.textContent.trim()'),'/Projects/Nested',
    'the selected folder is retained after disconnecting');
  await clickText('Choose folder');
  assert.equal(await q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Reconnect Dropbox")'),false);
  await clickText('Sync with Dropbox');
  await until('preview rows',()=>q('document.querySelectorAll(".dropbox-rows li").length >= 2'));
  assert.equal(await q('[...document.querySelectorAll(".dropbox-rows li strong")].map(x=>x.textContent.trim()).join(",")'), 'conflict.md,local.md,remote.md');
  assert.equal(await q('document.querySelectorAll(".dropbox-rows select")[0].selectedIndex'), 0);
  await clickText('View text changes');
  await until('highlighted differences', () => q('Boolean(document.querySelector("del") && document.querySelector("ins"))'));
  await clickText('Close comparison');
  await clickText('Use all LibrePaper versions');
  assert.equal(await q('document.querySelector(".dropbox-rows select").value'), 'export');
  await clickText('Use all Dropbox versions');
  assert.equal(await q('document.querySelector(".dropbox-rows select").value'), 'import');
  await q(`(() => {
    const rows=[...document.querySelectorAll('.dropbox-rows li')];
    for (const row of rows) {
      const path=row.querySelector('strong').textContent.trim();
      const select=row.querySelector('select');
      select.value=path==='remote.md'?'import':'skip';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    }
  })()`);
  await clickText('Review choices');
  await until('sync confirmation',()=>q('Boolean(document.querySelector("#dropbox-confirm-title"))'));
  assert.equal(await q('window.projectChanges.length + window.remoteUploads.length'), 0);
  await clickText('Cancel');
  await clickText('Review choices');
  await clickText('Apply sync');
  await until('sync result',()=>q('Boolean(document.querySelector("[role=status]"))'));
  assert.equal(await q('window.projectChanges.length'),1);
  assert.equal(await q('window.projectChanges[0].change.create[0].path'),'remote.md');
  assert.equal(await q('window.projectChanges[0].change.create[0].text'),'remote content');
  assert.equal(await q('window.remoteUploads.length'),0,'skipped conflict was not exported');
  assert.deepEqual(await q('window.testErrors'),[]);
  console.log('dropbox-browser: OAuth, folder picker, preview, conflict skip, and confirmed import passed');
} finally { await tab?.close(); server?.close(); removeTemporary(temp); }
