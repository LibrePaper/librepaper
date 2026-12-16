// Per-character native prose coverage probe. An annotated character counts as
// directly editable only if its PM replacement plans to the exact source splice.
import fs from 'node:fs';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { markSpecs, nodeSpecs, parse } from '../../web/src/lib/prosemirror/core.js';
import { createPositionMap } from '../../web/src/lib/prosemirror/positions.js';
import { planTransaction } from '../../web/src/lib/prosemirror/planner.js';

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
// Literal, unique prose selections; source comes from real project manuscripts.
const documents = [
  ['latex', 'docs/examples/tutorial-latex/librepaper.tex', ['Welcome to LibrePaper. Edit this sentence in the browser and watch the preview update.', 'LibrePaper compiles PDF in the browser']],
  ['markdown', 'docs/examples/tutorial-markdown/librepaper.md', ['Welcome to LibrePaper. Edit this sentence in the browser and watch the preview update.', 'This file is Markdown. LibrePaper renders it to HTML in the browser.']],
  ['quarto', 'docs/examples/tutorial-quarto/librepaper.qmd', ['Welcome to LibrePaper. Edit this sentence in the browser and watch the draft update.', 'Quarto combines Markdown prose with executable R or Python cells']],
  ['typst', 'docs/examples/tutorial-typst/librepaper.typ', ['Welcome to LibrePaper. Edit this sentence in the browser and watch the preview update.', 'Typst combines markup, math, and scripting in one compact source file.']],
  ['markdown', 'docs/examples/tutorial-markdown/sections/rendering.md', ['Browser client', 'Desktop app', 'Server']],
  ['quarto', 'docs/examples/tutorial-quarto/sections/rendering.qmd', ['Browser client', 'Desktop app', 'Server']],
  ['typst', 'docs/examples/tutorial-typst/sections/rendering.typ', ['Browser client', 'Desktop app', 'Server']],
  ['latex', 'docs/examples/tutorial-latex/sections/rendering.tex', ['Browser', 'Desktop app', 'Server']],
];
const totals = Object.fromEntries(['latex','markdown','quarto','typst'].map(f => [f, {ok:0,n:0,miss:[]} ]));
for (const [format, path, spans] of documents) {
  const source = fs.readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const doc = schema.nodeFromJSON(parse(source, format));
  const before = EditorState.create({doc});
  const map = createPositionMap(doc, source, format);
  const row = {ok:0,n:0,miss:[]};
  for (const needle of spans) {
    const from = source.indexOf(needle);
    if (from < 0 || source.indexOf(needle, from + 1) >= 0) throw Error(`${path}: missing or non-unique prose annotation: ${needle}`);
    for (let i=0; i<needle.length; i++) {
      const offset=from+i, visual=map.toVisual(offset,1), next=map.toVisual(offset+1,-1);
      row.n++; totals[format].n++;
      const fail=()=>{row.miss.push(offset);totals[format].miss.push(`${path}:${offset}`);};
      if (visual == null || next == null || next <= visual) { fail(); continue; }
      const original=source[offset], replacement=original === 'X' ? 'Y' : 'X';
      if (doc.textBetween(visual, next, '') !== original) { fail(); continue; }
      const tr=before.tr.insertText(replacement, visual, next);
      const after=before.apply(tr);
      const plan=planTransaction({before,after,source,format,map,transactions:[tr]});
      const expected=source.slice(0,offset)+replacement+source.slice(offset+1);
      if (plan?.source === expected) { row.ok++; totals[format].ok++; } else fail();
    }
  }
  console.log(`${path}: ${row.ok}/${row.n} (${row.n ? (100*row.ok/row.n).toFixed(1) : 'n/a'}%); first failed offsets: ${row.miss.slice(0,8).join(', ') || 'none'}`);
}
for (const [format,row] of Object.entries(totals)) console.log(`pooled ${format}: ${row.ok}/${row.n} (${row.n ? (100*row.ok/row.n).toFixed(1) : 'n/a'}%); first failed offsets: ${row.miss.slice(0,8).join(', ') || 'none'}`);
console.log('Selections are tutorial fixtures, not a representative corpus. This probes one-character planner eligibility, not live editing or IME behavior.');
