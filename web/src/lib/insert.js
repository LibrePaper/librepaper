// Semantic actions shared by the navbar and the source-format adapters.
/**
 * @typedef {(id: string, options: InsertOptions, context: NormalizedInsertContext) => string | InsertionResult} BuildFormatter
 */
import { buildLatex, latexRoot } from './insert-latex.js';
import { buildTypst } from './insert-typst.js';
import { m } from './paraglide/messages.js';
import { declaredBibliography } from './bibliography.js';

/**
 * @typedef InsertItem
 * @type {object}
 * @property {string} id
 * @property {string} label
 * @property {string} group
 * @property {string|null} [dialog]
 * @property {string} [keywords]
 */

/**
 * @param {string} id
 * @param {string} label
 * @param {string} group
 * @param {string|null} [dialog]
 * @param {string} [keywords='']
 * @returns {InsertItem}
 */
const item = (id, label, group, dialog, keywords = '') => ({ id, label, group, dialog, keywords });
export const INSERT_ACTIONS = [
  item('heading', m.insert_heading(), 'Structure', 'heading', 'subsection subsubsection'),
  item('abstract', m.insert_abstract(), 'Structure'), item('appendix', m.insert_appendix(), 'Structure'), item('toc', m.insert_toc(), 'Structure'),
  item('figure', m.insert_figure(), 'Figures and tables', 'figure', 'includegraphics'), item('table', m.common_table(), 'Figures and tables', 'table', 'tabular'),
  item('citation', m.common_citation(), 'References', 'citation'), item('bibliography', m.insert_bibliography(), 'References', 'bibliography'),
  item('cross-reference', m.common_cross_reference(), 'References', 'cross-reference'), item('label', m.insert_label(), 'References', 'label'),
  item('inline-math', m.common_inline_math(), 'Math'), item('display-math', m.insert_display_math(), 'Math', 'math', 'equation'),
  item('bulleted-list', m.common_bulleted_list(), 'Lists', null, 'itemize'), item('numbered-list', m.common_numbered_list(), 'Lists', null, 'enumerate'), item('description-list', m.insert_description_list(), 'Lists', null, 'description terms'),
  item('quote', m.insert_quote(), 'Text blocks', null, 'quote'), item('quotation', m.insert_quotation(), 'Text blocks', null, 'quotation'),
  item('code-block', m.insert_code_block(), 'Text blocks', 'code', 'verbatim listings'), item('footnote', m.insert_footnote(), 'Text blocks'), item('link', m.common_link(), 'Text blocks', 'link'),
  ...[['theorem', m.insert_theorem()], ['lemma', m.insert_lemma()], ['proposition', m.insert_proposition()], ['definition', m.insert_definition()], ['proof', m.insert_proof()], ['example', m.insert_example()], ['remark', m.insert_remark()]].map(([id, label]) => item(id, label, 'Scholarly blocks', 'environment')),
  item('page-break', m.common_page_break(), 'Layout'), item('horizontal-rule', m.insert_horizontal_rule(), 'Layout'), item('columns', m.common_columns(), 'Layout', 'columns', 'multicols'),
  item('custom-environment', m.common_environment(), 'Advanced', 'environment', 'custom newenvironment newtheorem'),
];
const formats = new Set(['latex', 'typst', 'markdown', 'quarto', 'org']);
const scholarly = new Set(['theorem','lemma','proposition','definition','proof','example','remark']);

/**
 * Whether a project file can be selected as a bibliography source for the
 * insertion dialog. Keep this format-specific: Org's cite processor accepts
 * BibTeX and CSL JSON, but not the YAML bibliography files supported by the
 * Markdown-family adapters.
 * @param {unknown} path
 * @param {string} [format]
 * @returns {boolean}
 */
export function isBibliographyPath(path, format = '') {
  const pattern = format === 'latex'
    ? /\.bib$/i
    : format === 'typst'
      ? /\.(?:bib|ya?ml)$/i
      : format === 'org'
        ? /\.(?:bib|json)$/i
        : /\.(?:bib|json|ya?ml)$/i;
  return pattern.test(String(path ?? ''));
}

/**
 * @typedef {{from: number; to: number; text: string}} Selection
 */

/** @typedef {{path: string, text?: string, url?: string, sha?: string, kind?: string} | string} InsertFile */

/**
 * @typedef InsertContext
 * @type {object}
 * @property {string} [text='']
 * @property {string} [format]
 * @property {string} [path]
 * @property {string} [entryText]
 * @property {string} [entryPath]
 * @property {Selection} [selection]
 * @property {InsertFile[]} [files]
 * @property {string} [targetId]
 */

/**
 * @typedef InsertOptions
 * @type {object}
 * @property {string} [title]
 * @property {number} [level]
 * @property {number} [rows]
 * @property {number} [columns]
 * @property {string} [src]
 * @property {string} [caption]
 * @property {string} [width]
 * @property {string} [label]
 * @property {string} [gap]
 * @property {string} [language]
 * @property {string} [alignment]
 * @property {boolean} [numbered]
 * @property {boolean} [header]
 * @property {string[]} [keys]
 * @property {string} [style]
 * @property {string} [locator]
 * @property {string} [file]
 * @property {string} [target]
 * @property {string} [url]
 * @property {string} [environment]
 * @property {boolean} [inMath]
 * @property {string} [argumentsText]
 * @property {string[]} [arguments]
 */

/** @typedef {Omit<InsertOptions, 'level'|'rows'|'columns'> & {level?: number|string, rows?: number|string, columns?: number|string, text?: string, path?: string, argumentsText?: string}} InsertionDraft */

/** @typedef {Omit<InsertContext, 'files'> & {text: string, selection: Selection, files: {path: string, text?: string, url?: string, sha?: string, kind?: string}[]}} NormalizedInsertContext */

/**
 * @param {string} path
 * @param {string} [base]
 * @returns {string}
 */
function relativePath(path, base) {
  if (/^(?:[a-z]+:|\/)/i.test(path)) return path;
  const from=(base || '').split('/').slice(0,-1),to=path.split('/');
  while(from.length && to.length && from[0]===to[0]){from.shift();to.shift();}
  return [...from.map(()=>'..'),...to].join('/');
}
const inline = new Set(['inline-math','citation','cross-reference','label','footnote','link']);

/**
 * @param {any} value
 * @returns {string}
 */
const plain = value => String(value ?? '');

/**
 * @param {any} value
 * @returns {string}
 */
const markdown = value => plain(value).replace(/[\\`*_{}\[\]<>]/g, '\\$&');

/**
 * @param {any} value
 * @returns {string}
 */
const html = value => plain(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/**
 * @param {any} value
 * @returns {string}
 */
const slug = value => plain(value).trim().replace(/[^\p{L}\p{N}_.:-]+/gu, '-').replace(/^-|-$/g, '') || 'item';

/**
 * @param {any} value
 * @returns {string}
 */
const url = value => { const s=plain(value).trim(); if (/^(?:javascript|data|vbscript):/i.test(s)) throw Error(m.insert_url_scheme_unsafe()); return s.replace(/[\s<>"()]/g,c=>encodeURIComponent(c)); };

/**
 * Text placed in Org prose. Org has no general escape, so the text goes in as
 * written, and each line break becomes a space.
 * @param {any} value
 * @returns {string}
 */
const org = value => plain(value).replace(/\r?\n/g, ' ');

/**
 * A link or footnote description. Org ends it at the first "]", so that
 * character is dropped.
 * @param {any} value
 * @returns {string}
 */
const orgDescription = value => org(value).replace(/]/g, '');

/**
 * A file name or target inside [[...]]. Brackets would end the link early.
 * @param {any} value
 * @returns {string}
 */
const orgTarget = value => org(value).replace(/[\[\]]/g, '');

/**
 * A URL inside [[...]], with the brackets percent-encoded.
 * @param {any} value
 * @returns {string}
 */
const orgUrl = value => url(value).replace(/[\[\]]/g, c => encodeURIComponent(c));

/** @param {InsertContext} [c] @returns {NormalizedInsertContext} */
function context(c = {}) { const text=plain(c.text); const selection=c.selection || {from:text.length,to:text.length,text:''}; const files=(c.files || []).map(file=>typeof file==='string'?{path:file,text:''}:file); return {...c, text, selection, files}; }
/**
 * @param {InsertContext} [input={}]
 * @returns {'code'|'comment'|'metadata'|'math'|'markup'}
 */
export function insertSyntaxContext(input) {
  const c=context(input), before=c.text.slice(0,c.selection.from), format=c.format;
  if (format === 'markdown' || format === 'quarto' || format === 'typst') {
    let fence=null;
    for (const line of before.split('\n')) {
      const m=line.match(/^\s*(`{3,}|~{3,})(.*)$/); if(!m)continue;
      if(!fence)fence=m[1]; else if(m[1][0]===fence[0] && m[1].length>=fence.length && !m[2].trim()) fence=null;
    }
    if(fence)return 'code';
    if((format==='markdown'||format==='quarto') && /^---\r?\n/.test(c.text)) {
      const closing=c.text.slice(4).search(/^(?:---|\.\.\.)\s*$/m); if(closing>=0 && before.length<closing+7)return 'metadata';
    }
    if(format!=='typst' && before.lastIndexOf('<!--')>before.lastIndexOf('-->'))return 'comment';
    if(format==='typst' && (before.lastIndexOf('/*')>before.lastIndexOf('*/') || /(^|[^:])\/\/[^\n]*$/.test(before)))return 'comment';
    if(format==='markdown' && /<span\s+data-math-style="(?:inline|display)">[^]*$/.test(before.slice(before.lastIndexOf('<span'))) && before.lastIndexOf('<span')>before.lastIndexOf('</span>'))return 'math';
    const line=before.slice(before.lastIndexOf('\n')+1);
    let ticks=0;for(const m of line.matchAll(/(?<!\\)`+/g)){if(!ticks)ticks=m[0].length;else if(ticks===m[0].length)ticks=0;}
    if(ticks)return 'code';
    if(format==='typst') {
      // Code expressions contain markup only inside content blocks. Refuse
      // raw expressions instead of inserting markup into function arguments.
      const start=before.lastIndexOf('#');
      if(start>=0){const tail=before.slice(start); if(/^#[\w.-]*\([^\[\]]*$/.test(tail) && (tail.match(/\(/g)||[]).length>(tail.match(/\)/g)||[]).length)return 'code';}
    }
  }
  if(format==='org') {
    // A source or example block still open at the caret is code, and a line
    // that begins "# " is a comment.
    let block=null;
    for(const line of before.split('\n')){
      const begin=/^[ \t]*#\+begin_(\w+)/i.exec(line);
      if(begin && block===null) block=begin[1].toLowerCase();
      else if(block!==null && /^[ \t]*#\+end_/i.test(line)) block=null;
    }
    if(block==='src'||block==='example')return 'code';
    if(/^[ \t]*#(?:[ \t]|$)/.test(before.slice(before.lastIndexOf('\n')+1)))return 'comment';
  }
  if(format==='latex') {
    if(/(^|[^\\])%[^\n]*$/.test(before))return 'comment';
    for(const env of ['verbatim','Verbatim','lstlisting','minted'])if(before.lastIndexOf(`\\begin{${env}}`)>before.lastIndexOf(`\\end{${env}}`))return 'code';
    if(before.lastIndexOf('\\(')>before.lastIndexOf('\\)') || before.lastIndexOf('\\[')>before.lastIndexOf('\\]'))return 'math';
    for(const env of ['equation','equation*','align','align*','gather','gather*'])if(before.lastIndexOf(`\\begin{${env}}`)>before.lastIndexOf(`\\end{${env}}`))return 'math';
  }
  const dollars=before.replace(/\\\$/g,'').match(/\$\$|\$/g)||[];
  let delimiter=null; for(const d of dollars){if(!delimiter)delimiter=d;else if(d===delimiter)delimiter=null;}
  return delimiter?'math':'markup';
}
/**
 * @param {string} id
 * @param {InsertContext} [input={}]
 * @returns {{enabled: boolean; reason?: string}}
 */
export function insertionAvailability(id, input = {}) {
  const c=context(input);
  if(!INSERT_ACTIONS.some(a=>a.id===id))return {enabled:false,reason:m.insert_unknown_insertion()};
  if(!formats.has(c.format))return {enabled:false,reason:m.insert_open_source_file()};
  const mode=insertSyntaxContext(c);
  if(['code','comment','metadata'].includes(mode))return {enabled:false,reason:mode==='metadata'?m.insert_move_out_metadata():mode==='code'?m.insert_move_out_code():m.insert_move_out_comment()};
  if(mode==='math' && id!=='label')return {enabled:false,reason:m.insert_move_out_equation()};
  if(id==='custom-environment' && !['latex','typst','quarto'].includes(c.format))return {enabled:false,reason:m.insert_custom_needs_format()};
  if(id==='custom-environment' && c.format==='typst' && !gatherInsertEnvironments(c).length)return {enabled:false,reason:m.insert_define_typst_function()};
  if(id==='cross-reference' && !gatherInsertTargets(c).length)return {enabled:false,reason:m.insert_add_target_first()};
  return {enabled:true};
}
/**
 * @param {InsertContext} [input={}]
 * @returns {string[]}
 */
export function gatherInsertEnvironments(input = {}) {
  const c=context(input), text=[c.text,c.entryText,...c.files.map(f=>f.text)].filter(Boolean).join('\n'), names=new Set();
  const regex=c.format==='latex'?/\\(?:newenvironment|renewenvironment|newtheorem)\*?\s*\{([^}]+)\}/g:/#let\s+([A-Za-z][\w-]*)\s*\([^)]*\bbody\b[^)]*\)/g;
  for(const m of text.matchAll(regex))names.add(m[1]);
  return [...names].sort();
}
/**
 * @typedef InsertField
 * @type {object}
 * @property {string} label
 * @property {string} defaultValue
 * @property {boolean} optional
 */

/**
 * @param {string} name
 * @param {InsertContext} [input={}]
 * @returns {InsertField[]}
 */
export function insertEnvironmentFields(name,input={}) {
  if(!/^[A-Za-z][\w-]*$/.test(name||''))return [];
  const c=context(input),source=[c.text,c.entryText,...c.files.map(f=>f.text)].filter(Boolean).join('\n');
  if(c.format==='latex'){
    const match=source.match(new RegExp('\\\\(?:newenvironment|renewenvironment)\\s*\\{'+name+'\\}\\s*\\[(\\d+)\\](?:\\s*\\[([^\\]]*)\\])?'));
    return Array.from({length:Math.min(9,Number(match?.[1])||0)},(_,i)=>({label:m.insert_argument_label({ index: i + 1 }),defaultValue:i===0?match?.[2]||'':'',optional:i===0&&match?.[2]!=null}));
  }
  if(c.format==='typst'){
    const match=source.match(new RegExp('#let\\s+'+name+'\\s*\\(([^)]*)\\)'));
    return (match?.[1].split(',')||[]).map(s=>s.trim()).filter(s=>s&&s!=='body'&&!s.includes(':')).map(label=>({label,defaultValue:'',optional:false}));
  }
  return [];
}
/**
 * @typedef InsertTarget
 * @type {object}
 * @property {string} id
 * @property {string} label
 * @property {'label'|'heading'} kind
 * @property {string} [path]
 * @property {boolean} [custom] true for an Org heading whose id is its CUSTOM_ID
 */

/**
 * @param {InsertContext} [input={}]
 * @returns {InsertTarget[]}
 */
export function gatherInsertTargets(input = {}) {
  const c=context(input), found=[], seen=new Set();
  const sources=[{path:c.path,text:c.text},...c.files.filter(f=>f.path!==c.path && typeof f.text==='string')];
  function add(id,title,kind,path,custom=false){if(!seen.has(id)){seen.add(id);found.push({id,label:title||id,kind,path,custom});}}
  for(const source of sources){
    // Org source and example blocks hold code, so headlines and labels in them do not count.
    const body=plain(source.text), unblocked=c.format==='org'?body.replace(/^[ \t]*#\+begin_(src|example)\b[\s\S]*?^[ \t]*#\+end_\1\b[^\n]*$/gim,''):body;
    const text=unblocked.replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1\s*$/gm,'');
    if(c.format==='latex'){
      for(const m of text.replace(/(?<!\\)%[^\n]*/g,'').matchAll(/\\label\s*\{([^}]+)\}/g))add(m[1],m[1],'label',source.path);
    }else if(c.format==='typst'){
      for(const m of text.matchAll(/<([\p{L}\p{N}_.:-]+)>/gu))add(m[1],m[1],'label',source.path);
    }else if(c.format==='org'){
      const lines=text.split('\n');
      lines.forEach((line,i)=>{
        const headline=/^\*+[ \t]+(.*)$/.exec(line);
        if(headline){
          // A property drawer directly below the headline may give a CUSTOM_ID.
          let custom=null;
          if(/^[ \t]*:PROPERTIES:[ \t]*$/i.test(lines[i+1]||'')){
            for(let j=i+2;j<lines.length&&!/^[ \t]*:END:[ \t]*$/i.test(lines[j])&&!/^\*+[ \t]/.test(lines[j]);j++){
              const property=/^[ \t]*:CUSTOM_ID:[ \t]+(\S+)/i.exec(lines[j]);
              if(property){custom=property[1];break;}
            }
          }
          // Trailing tags, such as :draft:, are not part of the title.
          const title=headline[1].replace(/[ \t]+:[\w@#%:-]+:[ \t]*$/,'').trim();
          if(custom||title)add(custom||title,title,'heading',source.path,Boolean(custom));
        }
        const name=/^[ \t]*#\+name:[ \t]*(\S+)/i.exec(line);
        if(name)add(name[1],name[1],'label',source.path);
      });
      for(const m of text.matchAll(/<<([^<>\n]+)>>/g))add(m[1],m[1],'label',source.path);
    }else{
      const counts=new Map();
      for(const m of text.matchAll(/^#{1,6}\s+(.+?)(?:\s+\{([^}]+)\})?\s*$/gm)){
        const explicit=m[2]?.match(/#([^\s}]+)/)?.[1];
        const title=m[1].replace(/[*_`]/g,'');
        const base=title.toLowerCase().replace(/[^\p{L}\p{N}_\-\s]/gu,'').replace(/\s/g,'-');
        const n=counts.get(base)||0;counts.set(base,n+1);
        add(explicit||base+(n?`-${n}`:''),title,'heading',source.path);
      }
      for(const m of text.matchAll(/\{[^}\n]*#([\w:.-]+)[^}]*\}|<a\s+(?:id|name)=["']([^"']+)["']/g))add(m[1]||m[2],m[1]||m[2],'label',source.path);
    }
  }
  return found;
}
/**
 * @param {string} value
 * @param {NormalizedInsertContext} c
 * @param {string} [prefix='']
 * @returns {string}
 */
export function uniqueLabel(value,c,prefix='') {
  let base=slug(value), used=new Set(gatherInsertTargets(c).map(x=>x.id));
  if(prefix && !base.startsWith(prefix+'-'))base=prefix+'-'+base;
  let result=base,n=2;while(used.has(result))result=base+'-'+n++;
  return result;
}
/**
 * @typedef EditOperation
 * @type {object}
 * @property {number} from
 * @property {number} to
 * @property {string} insert
 * @property {string} [path]
 */

// Metadata edits address the captured source, never a generated snippet.
/**
 * @param {NormalizedInsertContext} c
 * @param {Record<string, string>} additions
 * @returns {EditOperation[]}
 */
function metadata(c, additions) {
  const source=c.text, match=source.match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/);
  const edits=[],pending=[];
  for(const [key,value] of Object.entries(additions)) {
    const existing=match?.[0].match(new RegExp('^'+key+'\\s*:[^\\n]*','m'));
    if(!existing){pending.push(key+': '+value);continue;}
    const old=existing[0].slice(existing[0].indexOf(':')+1).trim();
    if(old===value)continue;
    if(!old)throw Error(m.insert_metadata_structured({ name: key }));
    edits.push({from:existing.index,to:existing.index+existing[0].length,insert:key+': '+value});
  }
  if(pending.length){const insert=pending.join('\n')+'\n',at=match?source.indexOf('\n')+1:0;edits.push({from:at,to:at,insert:match?insert:'---\n'+insert+'---\n\n'});}
  return edits;
}
/**
 * @param {string} id
 * @param {InsertOptions} o
 * @param {NormalizedInsertContext} c
 * @returns {{text: string; placeholder: string}}
 */
function markdownMath(id,o,c) {
  const body=c.selection.text||'x = y';
  if(c.format==='markdown' && insertSyntaxContext(c)!=='math') return {text:`<span data-math-style="${id==='inline-math'?'inline':'display'}">${html(body)}</span>`,placeholder:html(body)};
  const text=insertSyntaxContext(c)==='math'?(c.format==='markdown'&&c.text.slice(0,c.selection.from).lastIndexOf('<span')>c.text.slice(0,c.selection.from).lastIndexOf('</span>')?html(body):body):id==='inline-math'?`$${body}$`:`$$\n${body}\n$$${c.format==='quarto' && o.numbered!==false && o.label?` {#${o.label}}`:''}`;
  return {text,placeholder:body};
}
/**
 * @typedef InsertionResult
 * @type {object}
 * @property {string} text
 * @property {string} [placeholder]
 * @property {EditOperation[]} [additionalEdits]
 * @property {string[]} [notes]
 */

/**
 * @param {string} id
 * @param {InsertOptions} o
 * @param {NormalizedInsertContext} c
 * @returns {InsertionResult}
 */
function buildMarkdown(id,o,c) {
  const q=c.format==='quarto', selected=c.selection.text||'', body=selected||'Content.', notes=[], additionalEdits=[];
  let text='',placeholder=body;
  if(id==='heading'){
    placeholder=markdown(o.title||selected||'Heading');text='#'.repeat(o.level||1)+' '+placeholder;
    if(q){text+=` {${o.label?'#'+o.label+' ':''}${o.numbered===false?'.unnumbered':''}}`.replace(' {}','');if(o.numbered===true)additionalEdits.push(...metadata(c,{'number-sections':'true'}));}
    else if(o.label)text=`<a id="${html(o.label)}"></a>\n\n`+text;
  }else if(id==='abstract')text=q?`::: {.abstract}\n\n${selected||'Abstract text.'}\n\n:::`:`## Abstract\n\n${selected||'Abstract text.'}`;
  else if(id==='appendix')text=q?'## Appendix {.appendix}':'## Appendix';
  else if(id==='toc'){
    if(q){additionalEdits.push(...metadata(c,{toc:'true'}));text='';notes.push(m.insert_note_enable_toc());}
    else {text=gatherInsertTargets(c).filter(t=>t.kind==='heading').map(t=>`- [${markdown(t.label)}](#${url(t.id)})`).join('\n');if(!text)throw Error(m.insert_add_heading_before_toc());notes.push(m.insert_note_toc_links());}
  }else if(id==='figure'){
    if(!o.src)throw Error(m.insert_choose_image());
    const caption=markdown(o.caption||''); text=`![${caption}](${url(o.src)})`;
    if(q)text+=`{${[o.label?'#'+o.label:'',o.width?`width="${o.width}"`:''].filter(Boolean).join(' ')}}`.replace('{}','');
    else if(o.width || o.label || o.caption)text=`<figure${o.label?` id="${html(o.label)}"`:''}>\n<img src="${html(url(o.src))}" alt="${html(o.caption)}"${o.width?` style="width: ${o.width}"`:''}>${o.caption?`\n<figcaption>${html(o.caption)}</figcaption>`:''}\n</figure>`;
  }else if(id==='table'){
    const r=o.rows||3,cols=o.columns||3, header=o.header!==false;
    const cells=Array.from({length:r},(_,i)=>Array.from({length:cols},(_,j)=>i===0&&header?`Header ${j+1}`:`Cell ${i+1},${j+1}`));
    if(!header && q){
      const widths=Array.from({length:cols},(_,j)=>Math.max(...cells.map(row=>row[j].length))+2);
      const border='+'+widths.map(w=>'-'.repeat(w)).join('+')+'+';
      text=border+'\n'+cells.map(row=>'|'+row.map((cell,j)=>(' '+cell).padEnd(widths[j])).join('|')+'|\n'+border).join('\n');
      if(o.caption||o.label)text+='\n\n: '+markdown(o.caption||'Table')+(o.label?' {#'+o.label+'}':'');
    }else if(!header){text=`<table${o.label?` id="${html(o.label)}"`:''}>${o.caption?`\n<caption>${html(o.caption)}</caption>`:''}\n<tbody>\n${cells.map(row=>'<tr>'+row.map(cell=>`<td${o.alignment!=='default'?` style="text-align: ${o.alignment}"`:''}>${cell}</td>`).join('')+'</tr>').join('\n')}\n</tbody>\n</table>`; if(q)notes.push(m.insert_note_table_html());}
    else {
      const align=({left:':---',center:':---:',right:'---:'})[o.alignment]||'---';
      text=[cells[0],Array(cols).fill(align),...cells.slice(1)].map(row=>'| '+row.join(' | ')+' |').join('\n');
      if(q&&(o.caption||o.label))text+=`\n\n: ${markdown(o.caption||'Table')}${o.label?` {#${o.label}}`:''}`;
      else if(o.label||o.caption)text=(o.label?`<a id="${html(o.label)}"></a>\n\n`:'')+text+(o.caption?`\n\n${markdown(o.caption)}`:'');
    }
    placeholder=cells[0][0];
  }else if(id==='citation'){
    if(!o.keys?.length)throw Error(m.insert_select_reference());
    const keys=o.keys.map(key=>{if(!/^[\p{L}\p{N}_:.+-]+$/u.test(key))throw Error(m.insert_citation_key_unsupported());return '@'+key;});
    text=o.style==='narrative'?keys.join('; ')+(o.locator?` [${markdown(o.locator)}]`:''):`[${keys.join('; ')}${o.locator?', '+markdown(o.locator):''}]`;
    if(!/^bibliography\s*:/m.test(c.text) && !declaredBibliography({format:c.format,chapterPath:c.path,chapterText:c.text,entryPath:c.entryPath,entryText:c.entryText,texts:Object.fromEntries(c.files.map(f=>[f.path,f.text]))}).files.length){
      const files=c.files.filter(f=>isBibliographyPath(f.path,c.format));
      if(files.length===1)additionalEdits.push(...metadata(c,{bibliography:JSON.stringify(relativePath(files[0].path,c.path))}));
      else throw Error(m.insert_bib_first_for_citation());
    }
  }else if(id==='bibliography'){
    if(!o.file)throw Error(m.insert_choose_bib_file());
    const existing=c.text.match(/^bibliography\s*:\s*(.+)$/m);
    if(existing && !existing[1].includes(o.file))throw Error(m.insert_bib_already_named());
    additionalEdits.push(...metadata(c,{bibliography:JSON.stringify(o.file)}));
    text=q?'::: {#refs}\n:::':'## References';
  }else if(id==='cross-reference'){
    if(!o.target)throw Error(m.insert_choose_target());
    const target=gatherInsertTargets(c).find(t=>t.id===o.target);
    text=q && /^(sec|fig|tbl|eq|thm|lem|prp|def|exm)-/.test(o.target)?'@'+o.target:`[${markdown(target?.label||o.target)}](${target?.path&&target.path!==c.path?url(relativePath(target.path,c.path)):''}#${url(o.target)})`;
  }else if(id==='label')text=q?`[]{#${o.label}}`:`<a id="${html(o.label)}"></a>`;
  else if(['inline-math','display-math'].includes(id))return markdownMath(id,o,c);
  else if(['bulleted-list','numbered-list','description-list'].includes(id)){
    const lines=(selected||'First item\nSecond item').split(/\r?\n/).filter(s=>s.trim());
    if(id==='description-list')text=q?lines.map(line=>`${line}\n:   Description.`).join('\n\n'):`<dl>\n${lines.map(line=>`<dt>${html(line)}</dt>\n<dd>Description.</dd>`).join('\n')}\n</dl>`;
    else text=lines.map((line,i)=>(id==='bulleted-list'?'- ':`${i+1}. `)+line).join('\n');
    placeholder=id==='description-list'?'Description.':lines[0];
  }else if(id==='quote'||id==='quotation')text=(selected||'Quotation.').split('\n').map(line=>'> '+line).join('\n');
  else if(id==='code-block'){
    const content=selected||'code', longest=Math.max(2,...[...content.matchAll(/`+/g)].map(m=>m[0].length));const fence='`'.repeat(longest+1);
    text=fence+(o.language||'')+'\n'+content+'\n'+fence;placeholder=content;
  }else if(id==='footnote'){
    if(q)text=`^[${selected||'Note.'}]`;
    else {let n=1;while(c.text.includes(`[^note-${n}]`))n++;text='[^note-'+n+']';const definition='\n\n[^note-'+n+']: '+(selected||'Note.').replace(/\n/g,'\n    ')+'\n';if(c.selection.to===c.text.length){text+=definition;placeholder=selected||'Note.';}else additionalEdits.push({from:c.text.length,to:c.text.length,insert:definition});}
  }else if(id==='link'){placeholder=selected?selected.replace(/[\[\]]/g,'\\$&'):markdown(o.title||'Link');text='['+placeholder+']('+url(o.url||'https://example.com')+')';}
  else if(scholarly.has(id)){
    const title=id[0].toUpperCase()+id.slice(1), heading=o.title?markdown(o.title):title;
    if(q){const attr=['proof','remark'].includes(id)?`.${id}${o.label?' #'+o.label:''}`:'#'+o.label;text=`::: {${attr}}\n\n${o.title?'## '+heading+'\n\n':''}${body}\n\n:::`;}
    else text=`${o.label?`<a id="${html(o.label)}"></a>\n\n`:''}**${title}${o.title?` (${heading})`:''}.** ${body}`;
  }else if(id==='page-break')text=q?'{{< pagebreak >}}':'<div style="break-after: page;"></div>';
  else if(id==='horizontal-rule')text='***';
  else if(id==='columns'){
    const count=o.columns||2, gap=o.gap||'1em';
    text=q?`:::: {layout-ncol=${count}}\n\n${Array.from({length:count},(_,i)=>`::: {}\n${i===0?body:'Column content.'}\n:::`).join('\n\n')}\n\n::::`:`<div style="column-count: ${count}; column-gap: ${gap}">\n\n${body}\n\n</div>`;
    if(q&&o.gap)notes.push(m.insert_note_quarto_spacing());
  }else if(id==='custom-environment'){
    if(!/^[A-Za-z][\w-]*$/.test(o.environment||''))throw Error(m.insert_env_name_invalid());
    text=`::: {.${o.environment}}\n\n${body}\n\n:::`;notes.push(m.insert_note_div_styling());
  }
  return {text,placeholder,additionalEdits,notes};
}
/**
 * Org markup for each command. Org has no general escape, so text goes in
 * through the helpers above. A command Org cannot express is not built here:
 * insertionAvailability disables it, as it does for Markdown's unsupported cases.
 * @param {string} id
 * @param {InsertOptions} o
 * @param {NormalizedInsertContext} c
 * @returns {InsertionResult}
 */
function buildOrg(id,o,c) {
  const selected=c.selection.text||'', body=selected||'Content.', notes=[], additionalEdits=[];
  let text='',placeholder=body;
  // The keyword lines above a figure or table: the caption, then the name.
  const keywords=(caption,label)=>[caption?`#+CAPTION: ${org(caption)}`:'',label?`#+NAME: ${label}`:''].filter(Boolean).map(line=>line+'\n').join('');
  if(id==='heading'){
    placeholder=org(o.title||selected||'Heading');
    text='*'.repeat(o.level||1)+' '+placeholder;
    if(o.label)text+=`\n:PROPERTIES:\n:CUSTOM_ID: ${o.label}\n:END:`;
  }else if(id==='abstract')text=`#+BEGIN_abstract\n${selected||'Abstract text.'}\n#+END_abstract`;
  else if(id==='appendix')text='* Appendix';
  else if(id==='toc')text='#+TOC: headlines 2';
  else if(id==='figure'){
    if(!o.src)throw Error(m.insert_choose_image());
    // LaTeX takes a fraction of the line width, and HTML takes the CSS value as written.
    const latexWidth=o.width&&/%$/.test(o.width)?`${parseFloat(o.width)/100}\\linewidth`:o.width;
    const attributes=o.width?`#+ATTR_LATEX: :width ${latexWidth}\n#+ATTR_HTML: :width ${o.width}\n`:'';
    text=keywords(o.caption,o.label)+attributes+`[[file:${orgTarget(o.src)}]]`;
  }else if(id==='table'){
    const rows=o.rows||3,cols=o.columns||3,header=o.header!==false;
    const cells=Array.from({length:rows},(_,i)=>Array.from({length:cols},(_,j)=>i===0&&header?`Header ${j+1}`:`Cell ${i+1},${j+1}`));
    const cookie={left:'<l>',center:'<c>',right:'<r>'}[o.alignment];
    const line=row=>'| '+row.join(' | ')+' |';
    const table=[];
    // A row of alignment cookies sets each column's alignment, and Org hides it.
    if(cookie)table.push(line(Array(cols).fill(cookie)));
    if(header){table.push(line(cells[0]),'|'+Array(cols).fill('---').join('+')+'|');cells.slice(1).forEach(row=>table.push(line(row)));}
    else cells.forEach(row=>table.push(line(row)));
    text=keywords(o.caption,o.label)+table.join('\n');
    placeholder=cells[0][0];
  }else if(id==='citation'){
    if(!o.keys?.length)throw Error(m.insert_select_reference());
    const keys=o.keys.map(key=>{if(!/^[\p{L}\p{N}_:.+-]+$/u.test(key))throw Error(m.insert_citation_key_unsupported());return '@'+key;});
    text=`[${o.style==='narrative'?'cite/t':'cite'}:${keys.join(';')}${o.locator?' '+orgDescription(o.locator):''}]`;
    if(!/^[ \t]*#\+bibliography\s*:/im.test(c.text)){
      const files=c.files.filter(f=>isBibliographyPath(f.path,c.format));
      if(files.length===1)additionalEdits.push({from:0,to:0,insert:`#+bibliography: ${orgTarget(relativePath(files[0].path,c.path))}\n`});
      else throw Error(m.insert_bib_first_for_citation());
    }
  }else if(id==='bibliography'){
    if(!o.file)throw Error(m.insert_choose_bib_file());
    const existing=c.text.match(/^[ \t]*#\+bibliography\s*:\s*(.+)$/im);
    if(existing && !existing[1].includes(o.file))throw Error(m.insert_bib_already_named());
    if(!existing)additionalEdits.push({from:0,to:0,insert:`#+bibliography: ${orgTarget(o.file)}\n`});
    text='* References\n#+print_bibliography:';
  }else if(id==='cross-reference'){
    if(!o.target)throw Error(m.insert_choose_target());
    const target=gatherInsertTargets(c).find(t=>t.id===o.target);
    // A heading is linked by its CUSTOM_ID when it has one, and by its title otherwise.
    const search=target?.kind==='heading'?(target.custom?`#${o.target}`:`*${orgDescription(target.label)}`):orgTarget(o.target);
    const file=target?.path&&target.path!==c.path?`file:${orgTarget(relativePath(target.path,c.path))}::`:'';
    text=`[[${file}${search}]]`;
  }else if(id==='label')text=`<<${o.label}>>`;
  else if(id==='inline-math'){placeholder=selected||'x = y';text=`\\(${placeholder}\\)`;}
  else if(id==='display-math'){placeholder=selected||'x = y';text=`\\[\n${placeholder}\n\\]`;}
  else if(['bulleted-list','numbered-list','description-list'].includes(id)){
    const lines=(selected||'First item\nSecond item').split(/\r?\n/).filter(s=>s.trim()).map(line=>org(line));
    if(id==='description-list')text=lines.map(line=>`- ${line} :: Description.`).join('\n');
    else text=lines.map((line,i)=>(id==='bulleted-list'?'- ':`${i+1}. `)+line).join('\n');
    placeholder=id==='description-list'?'Description.':lines[0];
  }else if(id==='quote'||id==='quotation')text=`#+BEGIN_QUOTE\n${selected||'Quotation.'}\n#+END_QUOTE`;
  else if(id==='code-block'){
    const content=selected||'code';
    text=`#+BEGIN_SRC${o.language?' '+o.language:''}\n${content}\n#+END_SRC`;placeholder=content;
  }else if(id==='footnote'){placeholder=orgDescription(selected||'Note.');text=`[fn::${placeholder}]`;}
  else if(id==='link'){placeholder=orgDescription(selected||o.title||'Link');text=`[[${orgUrl(o.url||'https://example.com')}][${placeholder}]]`;}
  else if(scholarly.has(id)){
    const title=id[0].toUpperCase()+id.slice(1);
    text=`${o.label?`#+NAME: ${o.label}\n`:''}#+BEGIN_${id}\n*${title}${o.title?` (${org(o.title)})`:''}.* ${body}\n#+END_${id}`;
  }else if(id==='page-break')text='@@latex:\\newpage@@ @@html:<div style="break-after: page;"></div>@@';
  else if(id==='horizontal-rule')text='-----';
  // Org has no multicolumn text. A multicols special block exports to LaTeX's
  // multicols environment, and the count goes in as its option.
  else if(id==='columns')text=`#+ATTR_LATEX: :options ${o.columns||2}\n#+BEGIN_multicols\n${body}\n#+END_multicols`;
  return {text,placeholder,additionalEdits,notes};
}
/**
 * @typedef FinalInsertion
 * @type {InsertionResult & {selection: {anchor: number; head: number}}}
 */

/**
 * @param {string} id
 * @param {InsertionDraft} [options={}]
 * @param {InsertContext} [input={}]
 * @returns {FinalInsertion}
 */
export function buildInsertion(id, options = {}, input = {}) {
  const c=context(input), available=insertionAvailability(id,c);if(!available.enabled)throw Error(available.reason);
  const {level: draftLevel, rows: draftRows, columns: draftColumns, ...draftOptions} = options;
  /** @type {InsertOptions} */
  const o={...draftOptions, inMath: insertSyntaxContext(c)==='math',
    ...(draftLevel!==undefined?{level:Number(draftLevel)}:{}),
    ...(draftRows!==undefined?{rows:Number(draftRows)}:{}),
    ...(draftColumns!==undefined?{columns:Number(draftColumns)}:{}),
  };
  /** @type {[string, number][]} */
  const numericValidations = [['rows',100],['columns',30],['level',6]];
  for(const [key,max] of numericValidations) {
    if(o[key]!=null) {
      const n=Number(o[key]);
      if(!Number.isInteger(n)||n<1||n>max) throw Error(m.insert_number_range({ field: key === 'rows' ? m.insert_field_rows() : key === 'columns' ? m.insert_field_columns() : m.common_level(), max }));
      o[key]=n;
    }
  }
  if(o.width && !/^\d+(?:\.\d+)?(?:%|cm|mm|in|pt|px|em)$/.test(o.width) && !(c.format==='latex' && /^(?:\d*\.?\d+)?\\(?:line|text)width$/.test(o.width)))throw Error(m.insert_width_format());
  if(o.gap && !/^\d+(?:\.\d+)?(?:cm|mm|in|pt|px|em)$/.test(o.gap))throw Error(m.insert_gap_format());
  if(c.format==='latex'&&o.level>5)throw Error(m.insert_latex_levels());
  if(o.language && !/^[\w.+-]+$/.test(o.language))throw Error(m.insert_language_format());
  if(o.alignment && !['default','left','center','right'].includes(o.alignment))throw Error(m.insert_alignment_choice());
  const prefixes={heading:'sec',figure:'fig',table:'tbl','display-math':'eq',theorem:'thm',lemma:'lem',proposition:'prp',definition:'def',example:'exm',proof:'prf',remark:'rem'};
  if(c.format==='quarto'&&id==='display-math'&&o.numbered===true&&!o.label)o.label=id;
  if(o.label || id==='label' || (c.format==='quarto'&&scholarly.has(id)&&!['proof','remark'].includes(id)))o.label=uniqueLabel(o.label||id,c,c.format==='quarto'?prefixes[id]:'');
  if(id==='bibliography'){
    const whole=[c.text,c.entryText].filter(Boolean).join('\n');
    const exists=c.format==='typst'?/#bibliography\s*\(/.test(whole):c.format==='latex'?/\\(?:printbibliography|bibliography\s*\{)/.test(whole):c.format==='quarto'?/\{#refs\}/.test(c.text):c.format==='org'?/^[ \t]*#\+print_bibliography\s*:|^\*+[ \t]+References[ \t]*$/im.test(c.text):/^#{1,6}\s+References\s*$/im.test(c.text);
    if(exists)throw Error(m.insert_bib_exists());
  }
  const basePath=c.format==='latex' ? latexRoot(c) || c.path : c.path;
  if(o.src){
    if(c.format==='latex'&&!/\.(png|jpe?g|pdf)$/i.test(o.src))throw Error(m.insert_choose_latex_figure());
    if(c.format==='typst'&&!/\.(png|jpe?g|svg|gif|webp)$/i.test(o.src))throw Error(m.insert_choose_typst_image());
    o.src=relativePath(o.src,basePath);
  }
  if(o.file)o.file=relativePath(o.file,basePath);
  if(o.url)url(o.url);
  if(id==='citation' && ['latex','typst'].includes(c.format)){
    const setup=[c.text,c.entryText].filter(Boolean).join('\n');
    if(!(c.format==='latex'?/\\(?:bibliography|addbibresource|begin\{thebibliography\})/.test(setup):/#bibliography\s*\(/.test(setup)))throw Error(m.insert_bib_first_citation());
  }
  let result=c.format==='latex'?buildLatex(id,o,c):c.format==='typst'?buildTypst(id,o,c):c.format==='org'?buildOrg(id,o,c):buildMarkdown(id,o,c);
  if(typeof result==='string')result={text:result};
  /** @type {InsertionResult} */
  const resultObj = result;
  let text=resultObj.text||((resultObj.additionalEdits?.length && c.selection.text) || ''),prefix='',suffix='';
  if(text && !inline.has(id) && insertSyntaxContext(c)!=='math'){
    const before=c.text.slice(0,c.selection.from),after=c.text.slice(c.selection.to);
    prefix=before && !before.endsWith('\n\n')?(before.endsWith('\n')?'\n':'\n\n'):'';
    suffix=after && !after.startsWith('\n\n')?(after.startsWith('\n')?'\n':'\n\n'):'';
  }
  const needle=resultObj.placeholder || c.selection.text;
  const at=needle?text.indexOf(needle):-1;
  const selection=at>=0?{anchor:prefix.length+at,head:prefix.length+at+needle.length}:{anchor:prefix.length+text.length,head:prefix.length+text.length};
  const additionalEdits=[];
  for(const edit of resultObj.additionalEdits||[]){
    const previous=additionalEdits.find(e=>e.path===edit.path&&e.from===edit.from&&e.to===edit.to&&e.from===e.to);
    if(previous)previous.insert+=edit.insert;else additionalEdits.push({...edit});
  }
  return {...resultObj,text:prefix+text+suffix,selection,notes:[...(resultObj.notes||[]),...(id==='appendix'&&['typst','latex'].includes(c.format)?[m.insert_note_appendix_numbering()]:[])],additionalEdits};
}
