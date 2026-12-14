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
