import assert from "node:assert/strict";
import test from "node:test";
import { htmlFormat } from "../../src/lib/compiler-visual/html-format.js";
import { compileSourceEdits } from "../../src/lib/source-edits.js";

function apply(source, name, collapsed = false) {
  const head = source.indexOf("word");
  const plan = htmlFormat(source, { anchor: head + (collapsed ? 0 : 4), head }, name);
  if (!plan) return null;
  const result = compileSourceEdits(source, plan.changes).source;
  assert.equal(result.slice(plan.caret.head, plan.caret.anchor), collapsed ? "" : "word");
  assert.equal(result.indexOf("word"), plan.caret.head);
  return result;
}

test("HTML block styles replace only tag names at a caret inside an inline mark", () => {
  const original = "<p data-x='🌊'><em>word</em> &amp; more</p>";
  for (let i = 1; i <= 6; i++) {
    const heading = apply(original, "h" + i, true);
    assert.equal(heading, "<h" + i + " data-x='🌊'><em>word</em> &amp; more</h" + i + ">");
    assert.equal(apply(heading, "paragraph"), original);
  }
  assert.equal(apply("<p>word<p>next", "h1"), null);
});

test("HTML list styles preserve attributes and lift the selected item", () => {
  const original = '<p id="first">word</p>';
  const bullet = apply(original, "bullet");
  assert.equal(bullet, '<ul>\n  <li id="first">word</li>\n</ul>');
  const ordered = apply(bullet, "ordered");
  assert.equal(ordered, '<ol>\n  <li id="first">word</li>\n</ol>');
  assert.equal(apply(ordered, "ordered"), original);
  assert.equal(apply("<div><p>word</p></div>", "bullet"), "<div><ul><li>word</li></ul></div>");
  assert.equal(apply("<ul><li>A</li><li>word</li><li>B</li></ul>", "bullet"),
    "<ul><li>A</li></ul><p>word</p><ul><li>B</li></ul>");
});

test("HTML mark toggles preserve backwards selections, adjacent text and attributes", () => {
  const original = "<p>one word two</p>";
  for (const [name, tag] of Object.entries({ bold: "strong", italic: "em", subscript: "sub", superscript: "sup" })) {
    const marked = apply(original, name);
    assert.equal(marked, "<p>one <" + tag + ">word</" + tag + "> two</p>");
    assert.equal(apply(marked, name), original);
  }
  assert.equal(apply("<b>a word b</b>", "bold"), "<b>a </b>word<b> b</b>");
  assert.equal(apply("<i lang='en'>word</i>", "italic"), "<span lang='en'>word</span>");
});

test("HTML empty paragraph and mixed inline selections support outer block styles", () => {
  for (const [name, start, end] of [["h2", "<h2>", "</h2>"], ["bullet", "<ul>\n  <li>", "</li>\n</ul>"]]) {
    const empty = htmlFormat("<p></p>", { anchor: 3, head: 3 }, name);
    assert.equal(compileSourceEdits("<p></p>", empty.changes).source, start + end);
    assert.deepEqual(empty.caret, { anchor: start.length, head: start.length });

    const text = "A <em>word</em> here";
    const source = "<p>" + text + "</p>";
    const selection = { anchor: 3 + text.length, head: 3 };
    const plan = htmlFormat(source, selection, name);
    assert.equal(compileSourceEdits(source, plan.changes).source, start + text + end);
    assert.deepEqual(plan.caret, { anchor: start.length + text.length, head: start.length });
    assert.equal(htmlFormat(source, { anchor: source.indexOf("word"), head: 3 }, "bold"), null);
  }
});

test("HTML mutually exclusive scripts and mixed literal selections", () => {
  assert.equal(apply("<sub>word</sub>", "superscript"), "<sup>word</sup>");
  for (const inner of ["<strong>B</strong>", "<em>B</em>", "<!--hidden-->B"]) {
    const source = "<p>A " + inner + " C</p>";
    const range = { anchor: 3, head: source.length - 4 };
    const plan = htmlFormat(source, range, "bold", "A B C");
    if (inner.startsWith("<!--")) assert.equal(plan, null);
    else assert.equal(compileSourceEdits(source, plan.changes).source,
      "<p><strong>A " + (inner.startsWith("<em>") ? inner : "B") + " C</strong></p>");
  }
});
