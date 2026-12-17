import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

/** Build and serve a revision's real Editor; the caller owns browser and measurement policy. */
export async function startHost(root, variant, { comment = false, comments = comment ? 1 : 0 } = {}) {
  if (!isAbsolute(root) || !['legacy', 'pm'].includes(variant)) throw new Error('Expected absolute root and legacy or pm variant');
  if (!Number.isSafeInteger(comments) || comments < 0 || comments > 1000) throw new Error("Invalid comment count");
  const require = createRequire(join(root, 'web/package.json'));
  const load = name => import(pathToFileURL(require.resolve(name)).href);
  const [{ build }, { svelte }, { default: tailwindcss }] = await Promise.all([load('vite'), load('@sveltejs/vite-plugin-svelte'), load('@tailwindcss/vite')]);
  const temporary = await mkdtemp(join(tmpdir(), 'librepaper-comparison-'));
  let server;
  const close = async () => {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
    }
    await rm(temporary, { recursive: true, force: true });
  };
  try {
    const modules = {}, assets = new Map();
    for (const name of ['markdown', 'org', 'typst', 'typst-syntax']) {
      const envName = `LIBREPAPER_${name.toUpperCase().replaceAll('-', '_')}_WASM`;
      const bytes = await readFile(process.env[envName] || join(root, 'web/wasm', `${name}.wasm`));
      const digest = createHash('sha256').update(bytes).digest('hex');
      const url = `/wasm/${digest}/${name}.wasm`;
      modules[name] = url; assets.set(url, bytes);
    }
    const mirror = process.env.LATEXML_MIRROR_URL?.replace(/\/?$/, '/') || '';
    if (mirror && !/^https:\/\//i.test(mirror) && !/^http:\/\/127\.0\.0\.1[:/]/.test(mirror)) throw new Error('LATEXML_MIRROR_URL must use HTTPS or loopback HTTP');
    const imported = path => JSON.stringify(join(root, path));
    const entry = join(temporary, 'entry.js');
    await writeFile(entry, `
import ${imported('web/src/styles/app.css')};
import { tick } from ${imported('web/node_modules/svelte/src/index-client.js')};
import { EditorView } from ${imported('web/node_modules/@codemirror/view/dist/index.js')};
import { join as joinSession } from ${imported('web/src/lib/collab.js')};
import * as latex from ${imported('web/src/lib/latex.js')};
import Editor from ${imported('web/src/components/Editor.svelte')};
import { createClassComponent } from ${imported('web/node_modules/svelte/src/legacy/legacy-client.js')};
globalThis.LIBREPAPER_MODULES = ${JSON.stringify(modules)};
if (${JSON.stringify(mirror)}) latex.at(${JSON.stringify(mirror)});
Object.assign(document.documentElement.dataset, {theme:'librepaper',palette:'librepaper',mode:'light'});
let current;
window.mountTrial = async (format, source) => {
  if (format === 'latex' && !${JSON.stringify(mirror)}) throw Error('LaTeX comparison requires LATEXML_MIRROR_URL');
  if (current) { current.component.$destroy(); current.session.leave(); current.host.remove(); current = null; }
  const extension = {latex:'tex',typst:'typ',markdown:'md',quarto:'qmd'}[format];
  if (!extension) throw Error('Unsupported trial format');
  const host = document.createElement('main');
  host.style.cssText = 'height:100vh;width:760px;margin-inline:auto;display:flex;flex-direction:column;overflow:hidden';
  document.body.append(host);
  const session = joinSession({send:()=>{},mayEdit:true});
  const file = session.addText('paper.'+extension, source);
  const component = createClassComponent({component:Editor,target:host,props:{session,format,file,visual:true,paper:true,editable:true,keys:'default'}});
  current = {host,session,file,component};
  await tick();
  await new Promise(done => requestAnimationFrame(done));
  while (!window.trialRoot()) await new Promise(done => requestAnimationFrame(done));
  if (${JSON.stringify(variant === 'pm' && comments > 0)}) {
    const anchor = 'Stable unaffected paragraph';
    const from = source.indexOf(anchor);
    if (from < 0) throw Error('Comment comparison requires the stable paragraph anchor');
    const marks = [{ id: 'comparison-stable-comment', file, from, to: from + 6, highlight: false, color: null, selected: false }];
    const matches = [...source.matchAll(/\\brepeated\\b/g)];
    const count = ${JSON.stringify(comments)};
    if (matches.length < count - 1) throw Error('Insufficient repeated-word comment targets');
    for (let index = 0; index < count - 1; index++) {
      const occurrence = count === 2 ? matches.length - 1 : Math.floor(index * (matches.length - 1) / (count - 2));
      const at = matches[occurrence].index;
      marks.push({ id: 'comparison-repeated-' + index, file, from: at, to: at + 8, highlight: false, color: null, selected: false });
    }
    component.setCommentMarks(marks);
    const pm = host.querySelector('.pm-paper').pmEditor;
    const documentText = pm.state.doc.textBetween(0, pm.state.doc.content.size, '\\n');
    if (!documentText.includes('Stable unaffected paragraph')) throw Error('Stable visual anchor missing');
    const visualRepeated = [], visualStable = [];
    let editVisual = null;
    pm.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (const match of node.text.matchAll(/\\brepeated\\b/g)) visualRepeated.push(pos + match.index);
      for (const match of node.text.matchAll(/Stable/g)) visualStable.push(pos + match.index);
      const marker = node.text.indexOf('PERFEDITTARGET');
      if (marker >= 0) editVisual = pos + marker + 'PERFEDITTARGET'.length;
    });
    if (editVisual === null || visualStable.length !== 1 || visualRepeated.length !== matches.length) throw Error('Visual anchor occurrence counts differ');
    const expectedVisual = marks.map((mark, index) => {
      const occurrence = count === 2 ? matches.length - 1 : Math.floor((index - 1) * (matches.length - 1) / (count - 2));
      return { id: mark.id, text: source.slice(mark.from, mark.to), from: index === 0 ? visualStable[0] : visualRepeated[occurrence] };
    });
    window.assertTrialComments = insertedChars => {
      const byId = new Map();
      for (const node of host.querySelectorAll('[data-review-comment]')) {
        const id = node.getAttribute('data-review-comment');
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(node);
      }
      for (const mark of expectedVisual) {
        const nodes = byId.get(mark.id) || [];
        if (nodes.map(node => node.textContent).join('') !== mark.text) throw Error('Comment text drifted: ' + mark.id);
        const wanted = mark.from + (mark.from >= editVisual ? insertedChars : 0);
        const start = pm.posAtDOM(nodes[0], 0);
        const last = nodes[nodes.length - 1];
        const end = pm.posAtDOM(last, last.childNodes.length);
        if (start !== wanted || end !== wanted + mark.text.length) throw Error('Comment occurrence drifted: ' + mark.id);
      }
    };
    await tick();
    const deadline = performance.now() + 15000;
    let mark;
    do {
      mark = host.querySelector('.ProseMirror [data-review-comment="comparison-stable-comment"]');
      if (mark && mark.textContent === 'Stable' && mark.getClientRects().length &&
          getComputedStyle(mark).visibility !== 'hidden' && getComputedStyle(mark).display !== 'none') break;
      if (performance.now() > deadline) throw Error('Stable comparison comment is not visible with exact content');
      await new Promise(done => requestAnimationFrame(done));
    } while (true);
    window.assertTrialComments(0);
    if (session.textOf(file).toString() !== source) throw Error('Installing the comparison comment changed source');
  }
  if (${JSON.stringify(variant)} === "legacy") {
    // Match the PM page's 760 px minus two 40 px margins, accounting for the legacy gutter.
    const content = window.trialRoot();
    const style = getComputedStyle(content);
    const column = content.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    host.style.width = (host.clientWidth + 680 - column) + "px";
  }
};
window.readTrial = () => current.session.textOf(current.file).toString();
window.trialRoot = () => ${JSON.stringify(variant)} === 'pm' ? current?.host.querySelector('.ProseMirror') : current?.host.querySelector('.cm-content');
window.trialScroller = () => ${JSON.stringify(variant)} === 'pm' ? current?.host.querySelector('.pm-app-scroll') : EditorView.findFromDOM(current?.host.querySelector('.cm-editor'))?.scrollDOM;
window.selectTrial = async offset => {
  if (!Number.isInteger(offset) || offset < 0 || offset > window.readTrial().length) throw Error('Invalid native trial offset');
  current.component.selectIn(current.file, offset, offset, {focus:true});
  await tick();
};
`);
    const output = join(temporary, 'build');
    await build({ configFile: false, root: join(root, 'web'), logLevel: 'error',
      define: { __KATEX__: JSON.stringify('/katex/') },
      resolve: { alias: [{ find: /^loro-crdt$/, replacement: join(root, 'web/tests/helpers/loro-browser.js') }] },
      plugins: [tailwindcss(), svelte()],
      build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ['es'], fileName: () => 'trial.js', cssFileName: 'trial' } },
    });
    const katex = join(root, 'web/node_modules/katex/dist');
    server = createServer(async (request, response) => {
      try {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        if (assets.has(pathname)) { response.setHeader('Content-Type', 'application/wasm'); response.end(assets.get(pathname)); return; }
        if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/trial.css"><script type="module" src="/trial.js"></script>'); return; }
        const base = pathname.startsWith('/katex/') ? katex : output;
        const file = resolve(base, pathname.startsWith('/katex/') ? pathname.slice(7) : pathname.slice(1));
        if (!file.startsWith(base + sep) || !(await stat(file)).isFile()) { response.writeHead(404).end(); return; }
        const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.woff') ? 'font/woff' : file.endsWith('.ttf') ? 'font/ttf' : 'text/javascript';
        response.setHeader('Content-Type', type); response.end(await readFile(file));
      } catch { response.writeHead(404).end(); }
    });
    await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
    return { url: `http://127.0.0.1:${server.address().port}`, close };
  } catch (error) { await close(); throw error; }
}
