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
import { loroAlias } from "../helpers/loro.mjs";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-dropbox-browser-"));
const entry = join(temp, "entry.js"), out = join(temp, "build");
let server, tab;
try {
  writeFileSync(entry, `
    import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
    import Sync from ${JSON.stringify(join(root, "web/src/components/reader/Git.svelte"))};
    import SyncFileWorkspace from ${JSON.stringify(join(root, "web/src/components/reader/git/GitFileWorkspace.svelte"))};
    import { contentHash } from ${JSON.stringify(join(root, "web/src/lib/dropbox/api.js"))};
    import { mount, unmount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
    import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};
    import { setHostSwitches } from ${JSON.stringify(join(root, "web/src/lib/host-switches.js"))};
    setHostSwitches({dropbox:{app_key:'test-key'}});
    // The panel's half-minute tick runs fast, and the clock can be moved ahead.
    const realInterval = window.setInterval.bind(window);
    window.setInterval = (run, delay, ...rest) => realInterval(run, delay === 30000 ? 100 : delay, ...rest);
    const realNow = Date.now.bind(Date);
    window.clockOffset = 0;
    Date.now = () => realNow() + window.clockOffset;
    window.stallPopup = true;
    window.testErrors = [];
    addEventListener('error', event => window.testErrors.push(event.message));
    addEventListener('unhandledrejection', event => window.testErrors.push(String(event.reason)));
    window.projectChanges = [];
    window.remoteUploads = [];
    window.expireRemote = false;
    // One upload of the first push fails once, as a Dropbox outage would.
    window.failUpload = 'local-05.md';
    window.desktopMode = false;
    window.desktopAuthorizationUrls = [];
    window.desktopTokenCodes = [];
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
    window.refreshButton = () => document.querySelector('.sync-target-menu button[aria-label="Check for changes"]');
    window.projectReads = 0;
    const nativeFetch = fetch.bind(globalThis);
    globalThis.fetch = async (url, init={}) => {
      const path = String(url);
      const json = (value, status=200) => new Response(JSON.stringify(value), {status,headers:{'content-type':'application/json'}});
      if (path === 'https://api.dropboxapi.com/oauth2/token') {
        window.desktopTokenCodes.push(new URLSearchParams(init.body).get('code'));
        return json({access_token:'fake-token',expires_in:3600});
      }
      if (path === 'https://api.dropboxapi.com/2/auth/token/revoke') return new Response(null,{status:200});
      if (path === 'https://api.dropboxapi.com/2/users/get_current_account') return json({account_id:'db-user',email:'researcher@example.org'});
      if (path === 'https://api.dropboxapi.com/2/files/get_metadata') {
        const wanted = JSON.parse(init.body).path;
        const target = wanted === 'id:nested' ? '/Projects/Nested' : wanted;
        if (window.folderMissing && target==='/Projects/Nested') return json({error:{'.tag':'path',path:{'.tag':'not_found'}}},409);
        if (window.expireRemote) return json({error:{'.tag':'invalid_access_token'}},401);
        return json({'.tag':'folder',id:target==='/Projects/Nested'?'id:nested':'id:'+target,path_display:target});
      }
      if (path === 'https://api.dropboxapi.com/2/files/list_folder') {
        const args=JSON.parse(init.body);
        if (window.folderMissing && args.path==='/Projects/Nested') return json({error:{'.tag':'path',path:{'.tag':'not_found'}}},409);
        if (window.expireRemote) return json({error:{'.tag':'invalid_access_token'}},401);
        if (window.folderFailures-- > 0) return json({error:{'.tag':'temporary'}},503);
        return json({entries:args.path==='/Projects/Nested' ? window.nestedFiles : args.path==='/Projects' ? [{'.tag':'folder',name:'Nested',path_display:'/Projects/Nested'}] : window.remoteFiles, has_more:false});
      }
      if (path === 'https://content.dropboxapi.com/2/files/upload') {
        const arg=JSON.parse(init.headers['Dropbox-API-Arg']);
        if (window.failUpload && arg.path.endsWith('/'+window.failUpload)) { window.failUpload=null; return json({error:{'.tag':'temporary'}},503); }
        window.remoteUploads.push({arg,bytes:[...new Uint8Array(init.body)]});
        const name=arg.path.split('/').at(-1);
        const hash=await contentHash(new Uint8Array(init.body));
        if(!window.nestedFiles.some(file=>file.path_display===arg.path)) window.nestedFiles.push({'.tag':'file',name,path_display:arg.path,rev:'new-rev',content_hash:hash});
        return json({rev:'new-rev',content_hash:hash});
      }
      if (path.includes('/files/download')) {
        const downloadPath = JSON.parse(init.headers['Dropbox-API-Arg']).path;
        if (downloadPath.endsWith('/.librepaperignore')) {
          const rules = window.remoteUploads.find(upload=>upload.arg.path===downloadPath);
          return new Response(new Uint8Array(rules.bytes), {headers:{'Dropbox-API-Result':JSON.stringify({rev:'new-rev'})}});
        }
        const file = window.nestedFiles.find(file=>file.path_display===downloadPath);
        return new Response(new TextEncoder().encode('remote content'), {headers:{'Dropbox-API-Result':JSON.stringify({rev:file?.rev ?? 'remote-rev'})}});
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
    window.open = url => {
      if (window.desktopMode) { window.desktopAuthorizationUrls.push(String(url)); return null; }
      const popup = {closed:false, close(){this.closed=true}, location:{assign(url){
        const state = new URL(url).searchParams.get('state');
        if (window.stallPopup) return;
        setTimeout(() => { const channel=new NativeBroadcastChannel('librepaper-dropbox:'+state); channel.postMessage({type:'librepaper-dropbox-oauth',state,code:'fake-code'}); channel.close(); },20);
      }}};
      return popup;
    };
    const source = document.getElementById('reader-source');
    let workspace = null;
    function closeFile() {
      if (workspace) void unmount(workspace);
      workspace = null;
    }
    const view = createClassComponent({component:Sync, target:document.getElementById('sidebar'), props:{slug:'paper', open:true, revision:'saved', onfile(file) {
      closeFile();
      workspace = mount(SyncFileWorkspace, {target:source, props:{file, onclose:closeFile}});
    }}});
    window.editSaved = () => view.$set({revision:'edited'});
    window.sync = view;
    window.mountDesktop = async () => {
      view.$destroy();
      window.folderMissing = false;
      window.desktopMode = true;
      window.desktopTokenCodes = [];
      window.sync = mount(Sync, {target:document.getElementById('sidebar'), props:{slug:'paper', open:true, desktop:true}});
    };
    window.mountWithoutDropbox = () => {
      void unmount(window.sync);
      window.sync = mount(Sync, {target:document.getElementById('sidebar'), props:{slug:'paper', open:true, dropbox:false}});
    };
  `);
  await build({configFile:false,root:join(root,'web'),resolve:{alias:loroAlias},plugins:[tailwindcss(),svelte()],build:{outDir:out,emptyOutDir:true,minify:false,lib:{entry,formats:['es'],fileName:()=>'check.js',cssFileName:'check'}},logLevel:'error'});
  server=createServer((req,res)=>{
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    if(path==='/' ){res.setHeader('content-type','text/html');res.end('<!doctype html><html data-theme="librepaper"><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}main{display:grid;grid-template-columns:20rem minmax(0,1fr);height:100vh}#sidebar,#reader-source{min-width:0;min-height:0}.git-panel{height:100%}@media(max-width:767px){main{display:block}#sidebar{height:100%}#reader-source:has(.git-file-workspace){position:absolute;inset:0;background:var(--color-background)}}</style><link rel="stylesheet" href="/check.css"></head><body><main><aside id="sidebar"></aside><section id="reader-source"></section></main><script type="module" src="/check.js"></script></body></html>');return;}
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
  await until('Dropbox panel',()=>q('Boolean(document.querySelector("section[aria-label=Dropbox]"))'));
  const menu = () => q('[...document.querySelectorAll(".sync-provider option")].map(option=>[option.textContent.trim(),option.disabled])');
  const desktopOnly = 'Other sync options are available in the desktop app';
  assert.deepEqual(await menu(),[['Dropbox',false],['Git',true],['Local folder',true],[desktopOnly,true]]);
  assert.equal(await q('document.querySelector(".sync-provider select").value'),'dropbox');
  // A closed popup answers nothing, so Cancel is the way out of the wait.
  await clickText('Connect Dropbox');
  await clickText('Cancel');
  await until('sign-in cancelled',()=>q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Connect Dropbox" && !button.disabled) && !document.querySelector(".sync-target-loading")'));
  assert.equal(await q('Boolean(document.querySelector("[role=alert]"))'),false,'cancelling is not a failure');
  await q('window.stallPopup=false');
  await clickText('Connect Dropbox');
  await until('folder picker modal',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'));
  await until('folder load error',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open] [role=alert]"))'));
  assert.equal(await q('[...document.querySelectorAll(\'[role="dialog"][data-state="open"] button\')].find(button=>button.textContent.trim()==="Use this folder").disabled'),true,'folder errors cannot be confirmed');
  await clickText('Retry');
  await until('folder picker retry',()=>q('[...document.querySelectorAll(\'[role="dialog"][data-state="open"] button\')].some(button=>button.textContent.trim()==="Projects")'));
  assert.deepEqual(await q('[...document.querySelectorAll(".breadcrumbs button")].map(button=>button.textContent.trim())'),['Dropbox root']);
  assert.equal(await q('[...document.querySelectorAll(\'[role="dialog"][data-state="open"] button\')].find(button=>button.textContent.trim()==="Use this folder").disabled'),true,'the account root cannot be chosen');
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
  await until('automatic folder preview',()=>q('document.querySelectorAll(".conflict-list li").length===1 && document.querySelectorAll(".change-section li").length===6'));
  assert.deepEqual(await q('[...document.querySelectorAll("[role=tab]")].map(tab=>tab.textContent.trim())'),['Sync','History','Ignore']);
  await clickText('History');
  await until('Dropbox history tab',()=>q('document.querySelector("#git-tab-history").getAttribute("aria-selected")==="true"'));
  await clickText('Sync');
  await until('Dropbox preview preserved',()=>q('document.querySelector(".conflict-file")?.textContent.trim()==="conflict.md"'));
  assert.equal(await q('document.querySelector(".sync-target-menu")?.textContent.includes("Connected")'),false,'healthy state has no permanent Connected status');
  assert.equal(await q('document.querySelector(".sync-target-menu")?.textContent.includes("researcher@example.org")'),false,'account email is hidden from the panel');
  assert.equal(await q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Reconnect Dropbox")'),false,'healthy connection has no reconnect action');
  assert.equal(await q('document.querySelector(".conflict-file").textContent.trim()'),'conflict.md','conflicts appear before ordinary changes');
  assert.equal(await q('document.querySelector(".conflict-list input[type=radio]").value'),'local');
  assert.equal(await q('document.querySelector(".conflict-list input[type=radio]:checked").value'),'skip','Skip is the default conflict choice');
  await openConnectionMenu();
  assert.equal(await q('document.querySelector("[role=menu]").textContent.includes("researcher@example.org")'),true,'email is in the connection menu');
  assert.equal(await q('[...document.querySelectorAll("[role=menuitem]")].some(item=>item.textContent.includes("Reconnect"))'),false,'healthy connections need no reconnect action');
  await clickText('Change folder…');
  await until('change folder modal',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open] .breadcrumbs"))'));
  assert.deepEqual(await q('[...document.querySelectorAll(".breadcrumbs button")].map(button=>button.textContent.trim())'),['Dropbox root','Projects','Nested']);
  await clickText('Dropbox root');
  await until('change folder navigation',()=>q('[...document.querySelectorAll(".breadcrumbs button")].length===1'));
  await clickOpenDialogText('Cancel');
  await until('folder picker cancelled',()=>q('!document.querySelector("[role=dialog][data-state=open]")'));
  assert.equal(await q('document.querySelector(".sync-target-name")?.textContent.trim()'),'/Projects/Nested','cancel keeps the current folder');
  await openConnectionMenu();
  await clickText('Disconnect Dropbox');
  await until('Dropbox disconnect confirmation',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'));
  assert.match(await q('document.querySelector("[role=dialog]").textContent'),/Dropbox/);
  await clickOpenDialogText('Disconnect Dropbox');
  await until('Dropbox disconnected',()=>q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Connect Dropbox")'));
  await clickText('Connect Dropbox');
  await until('automatic preview after reauthorization',()=>q('document.querySelectorAll(".conflict-list li").length===1 && document.querySelectorAll(".change-section li").length===6'));
  assert.equal(await q('document.querySelector(".sync-target-name")?.textContent.trim()'),'/Projects/Nested','folder is remembered when reauthorizing');
  const readsBeforeCheck=await q('window.projectReads');
  assert.equal(await q('window.refreshButton().getAttribute("aria-label")'),'Check for changes');
  await q('window.refreshButton().click()');
  await until('manual Check for changes refreshed preview',()=>q('window.projectReads>' + readsBeforeCheck + ' && !document.querySelector(".sync-target-loading")'));
  assert.equal(await q('window.projectChanges.length+window.remoteUploads.length'),0,'manual refresh makes no transfer');
  const readsBeforeSchedule=await q('window.projectReads');
  await q('window.clockOffset += 5*60*1000');
  await until('check repeated after five minutes',()=>q('window.projectReads>' + readsBeforeSchedule + ' && !document.querySelector(".sync-target-loading")'));
  const readsBeforeEdit=await q('window.projectReads');
  await q('window.editSaved()');
  await until('edits mark the list out of date',()=>q('document.querySelector(".sync-target").innerText.includes("Your latest edits are not in this list yet")'));
  assert.equal(await q('window.projectReads'),readsBeforeEdit,'edits start no check');
  await q('document.querySelector(".sync-target").dispatchEvent(new PointerEvent("pointermove",{bubbles:true}))');
  await until('check on coming back to the panel',()=>q('window.projectReads>' + readsBeforeEdit + ' && !document.querySelector(".sync-target-loading")'), 15000);
  assert.equal(await q('document.querySelectorAll(".change-section li").length'),6);
  assert.equal(await q('document.querySelector(".conflict-list input[type=radio]:checked").value'),'skip','Skip resolves conflicts by default');
  await q(`for (let i=0; i<5; i++) {
    const name = 'local-0'+i+'.md';
    window.nestedFiles.push({'.tag':'file', name, path_display:'/Projects/Nested/'+name, rev:'other', content_hash:'changed'});
  }`);
  await q('window.refreshButton().click()');
  await until('collapsed conflicts',()=>q('document.querySelectorAll(".conflict-list li").length===5'));
  await q('document.querySelector(".conflict-bulk input[value=remote]").click()');
  assert.equal(await q('document.querySelector(".sync-pull .main").textContent.trim()'),'Pull 7 files to LibrePaper');
  await q('document.querySelector(".conflicts .more-files").click()');
  assert.equal(await q('document.querySelectorAll(".conflict-list input[value=remote]:checked").length'),6);
  await q('document.querySelector(".conflict-list li:last-child input[value=local]").click()');
  await clickText('Show less');
  assert.equal(await q('document.querySelectorAll(".conflict-list li").length'),5);
  assert.equal(await q('document.querySelectorAll(".conflict-bulk input:checked").length'),0);
  await q('document.querySelector(".conflicts .more-files").click()');
  assert.equal(await q('document.querySelector(".conflict-list li:last-child input:checked").value'),'local');
  await q('document.querySelector(".conflict-bulk input[value=skip]").click()');
  await q('window.nestedFiles.splice(2)');
  await q('window.refreshButton().click()');
  await until('original conflicts',()=>q('document.querySelectorAll(".conflict-list li").length===1'));
  await q('document.querySelector(".conflict-file").click()');
  await until('Dropbox difference in the main workspace', () => q('document.querySelectorAll("#reader-source .cm-content").length===2'));
  assert.equal(await q('document.querySelector("#reader-source").getBoundingClientRect().width>720'),true,'comparison fills the main area beside the sidebar');
  assert.equal(await q('document.querySelector("#reader-source .merge-editor").textContent.includes("remote content")'),true);
  assert.equal(await q('document.querySelector(".conflict-list input[type=radio]:checked").value'),'skip','opening a diff preserves Skip');
  assert.equal(await q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'),false,'the comparison is in the main workspace');
  await tab.resize(950,750);
  await until('narrow comparison in unified mode', () => q('document.querySelectorAll("#reader-source .cm-content").length===1'));
  await tab.resize(1100,850);
  await clickText('Close');
  await q(`document.querySelector('.conflict-bulk input[value="local"]').click()`);
  assert.equal(await q('document.querySelector(".conflict-list input[type=radio]:checked").value'),'local','All files selects LibrePaper');
  await q(`document.querySelector('.conflict-list input[value="remote"]').click()`);
  assert.equal(await q('document.querySelector(".conflict-list input[type=radio]:checked").value'),'remote','individual choice overrides bulk');
  const readsBeforeUnchangedRefresh = await q('window.projectReads');
  await q('window.refreshButton().click()');
  await until('unchanged conflict preview refreshed',()=>q('window.projectReads>' + readsBeforeUnchangedRefresh + ' && !document.querySelector(".sync-target-loading")'));
  assert.equal(await q('document.querySelector(".conflict-list input:checked").value'),'remote','refresh preserves a choice for the same versions');
  const readsBeforeChangedRefresh = await q('window.projectReads');
  await q(`(() => {
    const conflict = window.nestedFiles.find(file=>file.path_display==='/Projects/Nested/conflict.md');
    conflict.rev = 'updated-conflict-rev';
    window.refreshButton().click();
  })()`);
  await until('changed conflict preview refreshed',()=>q('window.projectReads>' + readsBeforeChangedRefresh + ' && !document.querySelector(".sync-target-loading")'));
  assert.equal(await q('document.querySelector(".conflict-list input:checked").value'),'skip','refresh resets a choice after the Dropbox revision changes');
  await tab.resize(320,650);
  assert.equal(await q('document.querySelector(".sync-changes").scrollWidth <= document.querySelector(".sync-changes").clientWidth'),true);
  await q('document.querySelector(".more-files").click()');
  assert.equal(await q('document.querySelectorAll(".change-section li").length'),13);
  await clickText("Show less");
  assert.equal(await q('document.querySelectorAll(".change-section li").length'),6);
  await q('document.querySelector(".sync-pull .more").click()');
  await q(`(() => {
    const field = document.querySelector(".sync-pull input");
    field.value = "Review field notes";
    field.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
  await clickText('Pull 1 file to LibrePaper');
  await until('named import',()=>q('window.projectChanges.length === 1 && document.querySelector(".push-action") && !document.querySelector(".sync-pull")'));
  assert.equal(await q('window.projectChanges[0].sync.message'), 'Review field notes');
  assert.equal(await q('window.remoteUploads.length'),0);
  assert.equal(await q('window.localSnapshot.texts["remote.md"]'),'remote content');
  await clickText('Push 12 files to Dropbox');
  // A transfer that stops part way says where, beside what is left after the automatic check.
  await until('stopped transfer compared again',()=>q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Push 7 files to Dropbox")'));
  const stopped = await q('document.querySelector(".sync-target").innerText');
  assert.ok(stopped.includes('Sync failed.'),stopped);
  assert.ok(stopped.includes('Sync stopped at local-05.md.'),stopped);
  assert.equal(stopped.includes('local-04.md'),false,'a file already sent is not offered again');
  assert.equal(await q('window.remoteUploads.length'),5,'the failed upload is not recorded');
  await clickText('Retry');
  await until('exports finished',()=>q('window.remoteUploads.length===12 && document.querySelector(".conflict-file") && !document.querySelector(".push-action")'));
  assert.deepEqual(await q('window.remoteUploads.map(upload=>upload.arg.path.split("/").at(-1))'),Array.from({length:12},(_,index)=>`local-${String(index).padStart(2,'0')}.md`),'Retry sends only the remaining files');
  await clickText("History");
  assert.deepEqual(await q('[...document.querySelectorAll("#git-pane-history .git-entry-name")].map(node=>node.textContent.trim())'),["Pushed 12 files","Pulled 1 file"]);
  assert.equal(await q('document.querySelector("#git-pane-history").textContent.includes("Review field notes")'),true);
  await clickText("Sync");
  assert.equal(await q('window.projectChanges.length'),1);
  assert.equal(await q('document.querySelector(".conflict-file").textContent.trim()'),'conflict.md');
  await q(`(() => {
    window.localSnapshot.texts['local-00.md']='edited';
    window.localSnapshot.tree.files['new.md']={kind:'text'};
    window.localSnapshot.texts['new.md']='new notes';
    delete window.localSnapshot.tree.files['local-01.md'];
    delete window.localSnapshot.texts['local-01.md'];
    window.refreshButton().click();
  })()`);
  await until('three change types',()=>q('document.querySelectorAll(".change-section .kind").length===3'));
  assert.deepEqual(await q('[...document.querySelectorAll(".kind")].map(el=>[el.firstElementChild.textContent,el.dataset.tip])'),[['M','Modified'],['D','Deleted'],['A','Added']]);
  await q(`(() => {
    window.localSnapshot.texts['local-00.md']='content for local-00.md';
    window.localSnapshot.tree.files['local-01.md']={kind:'text'};
    window.localSnapshot.texts['local-01.md']='content for local-01.md';
    delete window.localSnapshot.tree.files['new.md'];
    delete window.localSnapshot.texts['new.md'];
  })()`);
  await q('window.nestedFiles=window.nestedFiles.filter(file=>!file.path_display.endsWith("/remote.md"))');
  const writesBeforeDelete=await q('window.projectChanges.length');
  await q('window.refreshButton().click()');
  await clickText('Pull 1 file to LibrePaper');
  await until('deletion confirmation',()=>q('Boolean(document.querySelector("[role=dialog][data-state=open]"))'));
  assert.match(await q('document.querySelector("[role=dialog][data-state=open]").textContent'),/Delete 1 file from LibrePaper/);
  await q('[...document.querySelectorAll("[role=dialog][data-state=open] button")].find(button=>button.textContent.trim()==="Cancel").click()');
  assert.equal(await q('window.projectChanges.length'),writesBeforeDelete,'cancelled deletion does not write project changes');
  assert.equal(await q('window.remoteUploads.length'),12,'cancelled deletion does not write Dropbox changes');
  await q('window.expireRemote=true');
  await q('window.refreshButton().click()');
  await until('expired Dropbox session',()=>q('Boolean(document.querySelector("[role=alert]")?.textContent.toLowerCase().includes("expired"))'));
  assert.equal(await q('[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Reconnect Dropbox")'),true,'expired session offers contextual reconnect');
  assert.equal(await q('!document.querySelector(".sync-pull .main") || document.querySelector(".sync-pull .main").disabled'),true,'expired preview cannot be applied');
  await q(`(() => {
    window.expireRemote=false;
    window.localSnapshot.texts['conflict.md']='remote content';
    const remotePath='/Projects/Nested/remote.md';
    if(!window.nestedFiles.some(file=>file.path_display===remotePath)) window.nestedFiles.push({'.tag':'file',name:'remote.md',path_display:remotePath,rev:'remote-rev',content_hash:window.remoteHash});
    const conflict=window.nestedFiles.find(file=>file.path_display.endsWith('/conflict.md'));
    conflict.content_hash=window.remoteHash;
  })()`);
  await clickText('Reconnect Dropbox');
  await until('up-to-date Dropbox preview',()=>q('Boolean(document.querySelector(".sync-target-empty")) && !document.querySelector(".sync-target-loading")'));
  assert.equal(await q('document.querySelectorAll(".sync-changes").length'),0,'up-to-date project has no change list');
  assert.equal(await q('document.querySelectorAll(".sync-target .push-action, .sync-target .sync-pull").length'),0,'up-to-date project offers no transfer');
  assert.equal(await q('window.refreshButton().getAttribute("aria-label")'),'Check for changes','refresh remains available while up to date');
  await q('window.localSnapshot.tree.files["scratch.md"]={kind:"text"}; window.localSnapshot.texts["scratch.md"]="draft"; window.refreshButton().click()');
  await until('scratch file pending',()=>q('document.querySelector(".change-section")?.textContent.includes("scratch.md")'));
  await clickText('Ignore');
  await until('empty ignore file',()=>q('document.querySelector("#sync-ignore-editor")?.value===""'));
  await q(`(() => {
    const editor = document.querySelector("#sync-ignore-editor");
    editor.value = "scratch.md";
    editor.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
  await clickText('Save');
  await until('rules written to selected folder',()=>q('window.remoteUploads.length===13 && !document.querySelector("#sync-ignore-editor")?.disabled'));
  assert.equal(await q('window.remoteUploads.at(-1).arg.path'),'/Projects/Nested/.librepaperignore');
  assert.equal(await q('new TextDecoder().decode(new Uint8Array(window.remoteUploads.at(-1).bytes))'),'scratch.md');
  await clickText('Sync');
  await until('ignored file disappears from comparison',()=>q('Boolean(document.querySelector(".sync-target-empty")) && !document.querySelector(".sync-target-loading")'));
  assert.equal(await q('window.localSnapshot.texts["scratch.md"]'),'draft');
  assert.equal(await q('window.projectChanges.length'),writesBeforeDelete);
  await q(`(() => {
    window.beforeEmpty = { files: window.nestedFiles, texts: {...window.localSnapshot.texts} };
    window.nestedFiles = [];
    for (const path of Object.keys(window.localSnapshot.texts)) window.localSnapshot.texts[path] += " edited";
    window.refreshButton().click();
  })()`);
  await until('empty Dropbox target blocks remote choices',()=>q('document.querySelector(".sync-target .lp-text-warning[role=alert]") && document.querySelector(".conflict-bulk input[value=remote]")?.disabled'));
  assert.equal(await q('[...document.querySelectorAll(".conflict-list input[value=remote]")].every(input=>input.disabled)'),true);
  assert.equal(await q('document.querySelector(".conflict-bulk input[value=local]").disabled'),false,'keeping project copies can repopulate the target');
  assert.equal(await q('window.projectChanges.length'),writesBeforeDelete,'empty-target preview does not delete files');
  await q('window.nestedFiles=window.beforeEmpty.files; window.localSnapshot.texts=window.beforeEmpty.texts');
  await q('window.folderMissing=true');
  await q('window.refreshButton().click()');
  await until('missing folder recovery',()=>q('[...document.querySelectorAll(".sync-target button")].some(item=>item.textContent.trim()==="Change folder")'));
  await clickText('Change folder');
  await until('folder picker returns to root',()=>q('document.querySelector(".breadcrumbs [aria-current]")?.textContent.trim()==="Dropbox root"'));
  await clickOpenDialogText('Cancel');
  // Exercise the desktop-only manual PKCE handoff in the same mounted panel.
  await q('window.mountDesktop()');
  await until('desktop Dropbox provider selector',()=>q('Boolean(document.querySelector(".sync-provider select")?.querySelector("option[value=dropbox]"))'));
  assert.deepEqual(await menu(),[['Dropbox',false],['Git',false],['Local folder',false]]);
  assert.equal(await q('document.querySelector(".sync-provider select").value'),'branch','the desktop app starts on Git');
  await q(`(() => { const selector=document.querySelector('.sync-provider select'); selector.value='dropbox'; selector.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await clickText('Connect Dropbox');
  await until('desktop Dropbox code dialog',()=>q('Boolean(document.querySelector("#dropbox-authorization-code"))'));
  await clickText('Open Dropbox in browser');
  await until('system authorization URL captured',()=>q('window.desktopAuthorizationUrls.length===1'));
  const desktopAuthorization = new URL(await q('window.desktopAuthorizationUrls[0]'));
  assert.equal(desktopAuthorization.origin,'https://www.dropbox.com');
  assert.equal(desktopAuthorization.searchParams.get('response_type'),'code');
  assert.equal(desktopAuthorization.searchParams.get('code_challenge_method'),'S256');
  assert.ok(desktopAuthorization.searchParams.get('code_challenge'));
  assert.equal(desktopAuthorization.searchParams.has('redirect_uri'),false);
  assert.equal(desktopAuthorization.searchParams.has('state'),false);
  assert.equal(await q('Boolean(document.querySelector("#dropbox-authorization-code"))'),true,'desktop flow accepts the manually copied code without a popup');
  await q(`(() => {
    const input=document.querySelector('#dropbox-authorization-code');
    input.value='desktop-fake-code';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#dropbox-desktop-code').requestSubmit();
  })()`);
  await until('desktop authorization finished',()=>q('!document.querySelector("#dropbox-authorization-code") && !document.querySelector(".sync-target-loading")'));
  assert.deepEqual(await q('window.desktopTokenCodes'),['desktop-fake-code'],'manual code reaches the token exchange');
  await until('desktop folder chooser or remembered listing',()=>q('Boolean(document.querySelector(".sync-target-empty") || document.querySelector(".folder-list") || document.querySelector(".sync-target-menu"))'));
  assert.equal(await q('window.desktopAuthorizationUrls.length'),1,'desktop flow used the captured system-window URL without opening a popup');
  // A browser with no Dropbox has nothing to pick: the menu, and why.
  await q('window.mountWithoutDropbox()');
  await until('menu without Dropbox',()=>q('!document.querySelector(".sync-target") && Boolean(document.querySelector(".sync-provider select"))'));
  assert.deepEqual(await menu(),[['Git',true],['Local folder',true],[desktopOnly,true]]);
  assert.equal(await q('document.querySelector(".sync-provider select").value'),'branch');
  assert.equal(await q('document.querySelector(".git-panel > p").textContent.trim()'),desktopOnly);
  assert.equal(await q('document.querySelectorAll(".git-panel [role=tab], .git-panel a").length'),0);
  assert.deepEqual(await q('window.testErrors'),[]);
  console.log('dropbox-browser: OAuth, remembered folder, reviewed transfers, refresh, and compact sidebar passed');
} finally { await tab?.close(); server?.close(); removeTemporary(temp); }
