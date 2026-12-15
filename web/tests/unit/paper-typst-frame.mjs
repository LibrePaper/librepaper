import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createTypstPaperRenderer } from "../../src/lib/paper/typst-renderer.js";
import { splitTypstMarkedHtml, typstMarkedDocument } from "../../src/lib/paper/typst-blocks.js";

const typstWasm = new URL("../../wasm/typst.wasm", import.meta.url);

// The marked document keeps context-producing source intact and puts one marker
// before each rendered block and expanded include.
{
  const text = '#show: article.with(title: [A Title])\n\nFirst.\n\n#include "chapter.typ"\n\nLast.';
  const firstFrom = text.indexOf("First.");
  const includeFrom = text.indexOf("#include");
  const lastFrom = text.indexOf("Last.");
  const blocks = [
    { from: 0, to: firstFrom, kind: "ShowRule", render: false, rules: [[0, firstFrom - 1]] },
    { from: firstFrom, to: firstFrom + 6, kind: "Paragraph", render: true },
    { from: includeFrom, to: text.indexOf("\n", includeFrom), kind: "ModuleInclude", render: false },
    { from: lastFrom, to: text.length, kind: "Paragraph", render: true },
  ];
  const marked = typstMarkedDocument(text, blocks);
  assert.equal(marked.markers.length, 3);
  assert.ok(marked.source.includes("#show: article.with(title: [A Title])"));
  assert.ok(marked.source.includes('#include "chapter.typ"'));
  assert.ok(marked.source.includes(`id: "mark-${includeFrom}"`));
}

// A whole-document result keeps front matter ahead of the first block and
// maps include output to the include marker without losing later blocks.
{
  const first = { from: 10, to: 20, kind: "Paragraph", render: true };
  const include = { from: 30, to: 44, kind: "ModuleInclude", render: false };
  const last = { from: 50, to: 60, kind: "Paragraph", render: true };
  const markers = [first, include, last].map((block) => ({ marker: `mark-${block.from}`, block }));
  const html = '<header>Front matter</header><div id="mark-10"></div><p>First</p><div id="mark-30"></div><h1>Chapter</h1><div id="mark-50"></div><p>Last</p>';
  const split = splitTypstMarkedHtml(html, markers);
  assert.equal(split.before, "<header>Front matter</header>");
  assert.equal(split.blocks.get(first), "<p>First</p>");
  assert.equal(split.blocks.get(include), "<h1>Chapter</h1>");
  assert.equal(split.blocks.get(last), "<p>Last</p>");
  assert.equal(splitTypstMarkedHtml(html, markers.slice(0, 2))?.blocks.size, 2);
  assert.equal(splitTypstMarkedHtml(html, [...markers, markers[0]]), null);
}

if (!existsSync(typstWasm)) {
  console.log("typst.wasm is missing; skipping the Typst frame tests");
} else {
  const renderer = await createTypstPaperRenderer(readFileSync(typstWasm));

  // Aligned content is kept, in a div that carries its horizontal side.
  {
    assert.equal(renderer.render("#align(center)[Centered text]"), '<div style="text-align: center">Centered text</div>');
    assert.ok(renderer.render("#align(right + bottom)[R]").includes("text-align: right"));
    assert.ok(renderer.render("#align(top)[T]").includes("text-align: start"));
  }

  // Placed content is kept in the flow, ahead of the block's other content.
  {
    const html = renderer.render('#place(top + center, float: true, scope: "parent")[Placed]\n\nBody.');
    assert.ok(html.includes("Placed"), html);
    assert.ok(html.includes("<p>Body.</p>"), html);
  }

  // The content of the other layout containers is kept too: a grid's cells and a stack's children come one after another.
  {
    assert.equal(renderer.render("#pad(x: 1em)[Padded]"), "<p>Padded</p>");
    assert.equal(renderer.render("#grid(columns: 2, grid.cell(colspan: 2)[One], [Two], grid.hline())"), "<p>One</p><p>Two</p>");
    assert.equal(renderer.render("#stack(spacing: 1em, [Up], 2em, [Down])"), "<p>Up</p><p>Down</p>");
    assert.ok(renderer.render("#rotate(5deg)[Turned]").includes("Turned"));
    // A table is not a grid, and stays a table.
    assert.ok(renderer.render("#table(columns: 2, [a], [b])").startsWith("<table>"));
  }

  // A source that does not compile still draws nothing.
  assert.equal(renderer.render("#unknown-function()"), "");

  // The frame of a template: what it writes before the body and after it.
  const template = `#let article(title: none, abstract: none, body) = {
  align(center, text(17pt, weight: "bold", title))
  block[*Abstract.* #abstract]
  body
  heading(numbering: none)[References]
}
#show: article.with(title: [A Title], abstract: [Short abstract.])
`;
  {
    const f = renderer.frame(template);
    assert.notEqual(f, null);
    assert.ok(f.before.includes("A Title"), f.before);
    assert.ok(f.before.includes("Short abstract."), f.before);
    assert.ok(f.after.includes("References"), f.after);
    assert.ok(!f.before.includes("lp-frame-mark"), f.before);
    assert.ok(!f.after.includes("lp-frame-mark"), f.after);
  }

  // A block compiled after the template carries the frame, and unframe takes it off.
  {
    const html = renderer.render(template + "\nFirst paragraph.\n");
    assert.ok(html.includes("Short abstract."), html);
    assert.equal(renderer.unframe(html, template), "<p>First paragraph.</p>");
  }

  // A prefix that writes nothing has an empty frame, and unframe changes nothing.
  {
    assert.deepEqual(renderer.frame("#set text(11pt)\n"), { before: "", after: "" });
    assert.equal(renderer.unframe("<p>x</p>", "#set text(11pt)\n"), "<p>x</p>");
  }

  // A prefix that does not compile has no frame, and unframe changes nothing.
  {
    assert.equal(renderer.frame("#unknown-function()\n"), null);
    assert.equal(renderer.unframe("<p>x</p>", "#unknown-function()\n"), "<p>x</p>");
  }

  // HTML the frame does not fit is returned as it is.
  assert.equal(renderer.unframe("<p>unrelated</p>", template), "<p>unrelated</p>");
}
