import assert from "node:assert/strict";
import { PAPER_FORMATS, paperFormat } from "../../src/lib/paper/formats.js";

// What the core reads from each adapter, and the values that reproduce the behaviour
// the core had when it branched on the format by name.
const expected = {
  markdown: { module: "markdown", numbersMath: true, paragraphOnly: true, headStyle: false },
  quarto: { module: "markdown", numbersMath: true, paragraphOnly: true, headStyle: false },
  org: { module: "org", numbersMath: true, paragraphOnly: false, headStyle: false },
  typst: { module: "typst", numbersMath: false, paragraphOnly: false, headStyle: true },
  latex: { module: "latex", numbersMath: false, paragraphOnly: false, headStyle: false },
};

assert.deepEqual([...PAPER_FORMATS].sort(), Object.keys(expected).sort());
assert.equal(paperFormat("nope"), null);

for (const name of PAPER_FORMATS) {
  const adapter = paperFormat(name);
  const want = expected[name];
  assert.equal(adapter.module, want.module, name);
  for (const field of ["splitBlocks", "blockSource", "ready", "folds"]) assert.equal(typeof adapter[field], "function", `${name}.${field}`);
  assert.equal(typeof adapter.numbersMath, "boolean", name);
  assert.equal(adapter.numbersMath, want.numbersMath, name);
  assert.ok(adapter.loneParagraph instanceof RegExp, name);
  assert.equal(typeof adapter.paragraphOnly, want.paragraphOnly ? "function" : "undefined", name);
  assert.equal(typeof adapter.headStyle, want.headStyle ? "function" : "undefined", name);
  // Every format recognises a plain paragraph.
  assert.ok(adapter.loneParagraph.test("<p>Hello <em>there</em></p>\n"), name);
  assert.ok(!adapter.loneParagraph.test("<h1>Title</h1>"), name);
  assert.ok(!adapter.loneParagraph.test("<p>a</p><p>b</p><ul><li>x</li></ul>"), name);
}

// Wrappers: Org's section and LaTeXML's ltx_para div.
assert.ok(paperFormat("org").loneParagraph.test("<section id=\"s\">\n<p>Text</p>\n</section>"));
assert.ok(paperFormat("latex").loneParagraph.test('<div class="ltx_para">\n<p class="ltx_p">Text</p>\n</div>'));

// Typst's head style is its renderer's math CSS, keyed "typst", and nothing without it.
assert.deepEqual(paperFormat("typst").headStyle({ mathCss: "m{}" }), { id: "typst", css: "m{}" });
assert.equal(paperFormat("typst").headStyle({}), null);

// Markdown and Quarto share the tree check: a top-level paragraph passes, a list item does not.
for (const name of ["markdown", "quarto"]) {
  const only = paperFormat(name).paragraphOnly;
  const text = "Plain *para*\n\n- item text\n";
  assert.equal(only(text, { from: 0, to: 12 }), true, name);
  assert.equal(only(text, { from: 14, to: 25 }), false, name);
}
