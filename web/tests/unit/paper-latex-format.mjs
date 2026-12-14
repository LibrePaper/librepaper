import assert from "node:assert/strict";
import { paperFormat } from "../../src/lib/paper/formats.js";
import { latexBlockKey, latexFragment, splitLatexBlocks } from "../../src/lib/paper/latex-blocks.js";

const format = paperFormat("latex");
assert.ok(format);
assert.equal(format.module, "latex");
await format.ready();

const first = "\\documentclass{article}\n\\begin{document}\n\nAlpha paragraph.\n\nBeta paragraph.\n\\end{document}\n";
const project = { main: "main.tex", texts: { "main.tex": first, "other.tex": "x" } };

function run(text) {
  const jobs = [];
  const renderer = { render: () => "", prepare: (job) => jobs.push(job) };
  format.prepare(text, renderer, project, () => {});
  return jobs[0];
}

// The job holds the project with the edited text, and a fragment per drawn block keyed by its source.
{
  const job = run(first);
  const blocks = splitLatexBlocks(first);
  const drawn = blocks.filter((block) => block.render);
  assert.ok(drawn.length >= 2);
  assert.deepEqual(job.tree.texts["main.tex"], first);
  assert.equal(job.tree.texts["other.tex"], "x");
  assert.equal(job.tree.main, "main.tex");
  assert.deepEqual(job.fragments.map((item) => item.key).sort(), drawn.map((block) => format.blockSource(first, block, blocks)).sort());
  // The source is lazy: a function that builds the whole fragment, called only on a miss.
  for (const item of job.fragments) assert.equal(typeof item.source, "function");
  job.fragments.forEach((item, index) => assert.equal(item.source(), latexFragment(first, drawn[index], blocks)));
  // The first call has no earlier text, so the blocks stay in document order.
  assert.deepEqual(job.fragments.map((item) => item.key), drawn.map((block) => latexBlockKey(first, block, blocks)));
}

// The whole document's split maps each block's HTML to its fragment key.
{
  const job = run(first);
  assert.ok(job.whole.source.includes("LPBLOCK"));
  const markers = [...job.whole.source.matchAll(/LPBLOCK\d+X/g)].map((match) => match[0]);
  const html = markers.map((marker, index) => `<div class="ltx_para"><p class="ltx_p">${marker}</p></div><div class="ltx_para"><p class="ltx_p">body ${index}</p></div>`).join("");
  const split = job.whole.split(`<article class="ltx_document">${html}</article>`);
  assert.equal(split.size, markers.length);
  const keys = new Set(job.fragments.map((item) => item.key));
  for (const key of split.keys()) assert.ok(keys.has(key));
}

// The block that holds the first changed offset is compiled first.
{
  const edited = first.replace("Beta paragraph.", "Beta paragraphs.");
  const job = run(edited);
  const blocks = splitLatexBlocks(edited);
  const target = blocks.find((block) => block.render && edited.slice(block.from, block.to).includes("Beta"));
  assert.equal(job.fragments[0].key, latexBlockKey(edited, target, blocks));
}

// The TitleBlock's fragment asks for the title header; the other fragments do not.
{
  const text = "\\documentclass{article}\n\\title{T}\n\\begin{document}\n\\maketitle\n\nAlpha.\n\\end{document}\n";
  const job = run(text);
  const blocks = splitLatexBlocks(text);
  const titleKey = latexBlockKey(text, blocks.find((block) => block.kind === "TitleBlock"), blocks);
  const titleItem = job.fragments.find((item) => item.key === titleKey);
  assert.equal(titleItem.title, true);
  for (const item of job.fragments) if (item !== titleItem) assert.notEqual(item.title, true);
}

// Figures: bytes are fetched in the background, then the renderer is cleared and prepared again.
{
  const text = "\\documentclass{article}\n\\graphicspath{{fig/}}\n\\begin{document}\n\n\\includegraphics{a}\n\\end{document}\n";
  const bytes = new Uint8Array([1]);
  let fetches = 0;
  let resolveFetch;
  const figureProject = {
    main: "main.tex",
    texts: { "main.tex": text },
    assets: { "fig/a.png": "sha1" },
    figureBytes: (digests) => {
      fetches++;
      assert.deepEqual(digests, { "fig/a.png": "sha1" });
      return new Promise((resolve) => (resolveFetch = resolve));
    },
  };
  const jobs = [];
  let cleared = 0;
  const renderer = { render: () => "", prepare: (job) => jobs.push(job), clear: () => { cleared++; jobs.length = jobs.length; } };
  const figureFormat = paperFormat("latex");
  figureFormat.prepare(text, renderer, figureProject, () => {});
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].tree.assets, {});
  assert.equal(fetches, 1);
  const figureBlocks = splitLatexBlocks(text);
  const withFigure = figureBlocks.find((block) => block.render && text.slice(block.from, block.to).includes("includegraphics"));
  const without = figureBlocks.find((block) => block.render && block !== withFigure);
  const keyBefore = figureFormat.blockSource(text, withFigure, figureBlocks);
  const plainBefore = without && figureFormat.blockSource(text, without, figureBlocks);
  resolveFetch({ "fig/a.png": bytes });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Only the figure block's key changed, and nothing was cleared.
  assert.equal(cleared, 0);
  assert.notEqual(figureFormat.blockSource(text, withFigure, figureBlocks), keyBefore);
  if (without) assert.equal(figureFormat.blockSource(text, without, figureBlocks), plainBefore);
  assert.ok(jobs[1].fragments.some((item) => item.key === figureFormat.blockSource(text, withFigure, figureBlocks)));
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].tree.assets["fig/a.png"], bytes);
  // The bytes are held for this digest: no second fetch.
  figureFormat.prepare(text, renderer, figureProject, () => {});
  assert.equal(fetches, 1);
  assert.equal(jobs[2].tree.assets["fig/a.png"], bytes);
}

// A fetch that returns nothing is not retried and does not loop.
{
  const text = "\\documentclass{article}\n\\begin{document}\n\n\\includegraphics{fig/b.png}\n\\end{document}\n";
  let fetches = 0;
  const failing = { main: "main.tex", texts: { "main.tex": text }, assets: { "fig/b.png": "sha2" }, figureBytes: () => (fetches++, Promise.resolve({})) };
  let cleared = 0;
  const jobs = [];
  const renderer = { render: () => "", prepare: (job) => jobs.push(job), clear: () => cleared++ };
  const failFormat = paperFormat("latex");
  failFormat.prepare(text, renderer, failing, () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  failFormat.prepare(text, renderer, failing, () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fetches, 1);
  assert.equal(cleared, 0);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[1].tree.assets, {});
}

// Dependencies: inputs and the bibliography are part of a block's key.
{
  const text = "\\documentclass{article}\n\\begin{document}\n\n\\input{sec}\n\n\\citep{a} cited.\n\nPlain words.\n\\end{document}\n";
  const blocks = splitLatexBlocks(text);
  const body = (needle) => blocks.find((block) => block.render && text.slice(block.from, block.to).includes(needle));
  const input = body("\\input{sec}");
  const cite = body("\\citep");
  const plain = body("Plain");
  assert.ok(input && cite && plain);
  const keyOf = (block, files) => format.blockSource(text, block, blocks, files, "main.tex");
  const base = { "main.tex": text, "refs.bib": "@book{a}" };

  const missing = keyOf(input, base);
  const present = keyOf(input, { ...base, "sec.tex": "one" });
  assert.notEqual(present, missing);
  assert.notEqual(keyOf(input, { ...base, "sec.tex": "two" }), present);
  assert.equal(keyOf(input, { ...base, "sec.tex": "one" }), present);

  // A nested input is followed.
  const nested = { ...base, "sec.tex": "\\input{sub}", "sub.tex": "a" };
  assert.notEqual(keyOf(input, { ...nested, "sub.tex": "b" }), keyOf(input, nested));

  // A cite follows the bibliography; a block without one does not.
  assert.notEqual(keyOf(cite, { ...base, "refs.bib": "@book{b}" }), keyOf(cite, base));
  assert.equal(keyOf(plain, { ...base, "refs.bib": "@book{b}" }), keyOf(plain, base));

  // Without files the key is the plain one.
  assert.equal(format.blockSource(text, input, blocks, null, "main.tex"), latexBlockKey(text, input, blocks));
  assert.equal(format.blockSource(text, cite, blocks), latexBlockKey(text, cite, blocks));

  // Prepare's fragment keys agree with blockSource for the same files.
  const files = { ...base, "sec.tex": "one" };
  const jobs = [];
  format.prepare(text, { render: () => "", prepare: (job) => jobs.push(job) }, { main: "main.tex", texts: files }, () => {});
  const drawn = blocks.filter((block) => block.render);
  assert.deepEqual(jobs[0].fragments.map((item) => item.key).sort(), drawn.map((block) => keyOf(block, files)).sort());
  const markers = [...jobs[0].whole.source.matchAll(/LPBLOCK\d+X/g)].map((match) => match[0]);
  const html = markers.map((marker) => `<div class="ltx_para"><p class="ltx_p">${marker}</p></div><div class="ltx_para"><p class="ltx_p">x</p></div>`).join("");
  const keys = new Set(jobs[0].fragments.map((item) => item.key));
  for (const key of jobs[0].whole.split(`<article class="ltx_document">${html}</article>`).keys()) assert.ok(keys.has(key));
}
