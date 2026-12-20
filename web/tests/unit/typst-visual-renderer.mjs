import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createTypstPaperRenderer } from "../../src/lib/paper/typst-renderer.js";
const typstWasm = new URL("../../wasm/typst.wasm", import.meta.url);

if (!existsSync(typstWasm)) {
  console.log("typst.wasm is missing; skipping the Typst Visual renderer tests");
} else {
  const renderer = await createTypstPaperRenderer(readFileSync(typstWasm));

  const html = renderer.render("= Hello there\n\nSome text with $x^2$ in it.");
  assert.match(html, /Hello there/);
  assert.match(html, /<math/);
  assert.doesNotMatch(html, /<body|<html/);
  assert.ok(renderer.mathCss.length > 0);
  assert.equal(renderer.render("= Same"), renderer.render("= Same"));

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

  renderer.destroy();
}
