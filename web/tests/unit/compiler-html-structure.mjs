import assert from "node:assert/strict";
import test from "node:test";
import { htmlStructure } from "../../src/lib/compiler-visual/html-structure.js";

function step(marked, action) {
  const at = marked.indexOf("|");
  const main = "index.html";
  const plan = htmlStructure({ main, texts: { [main]: marked.replace("|", "") } }, main, at, action);
  return plan && plan.source.slice(0, plan.caret) + "|" + plan.source.slice(plan.caret);
}

test("HTML paragraph split, Backspace and Delete preserve surrounding markup", () => {
  const before = "<p>Hi 🌊|again</p>";
  const after = "<p>Hi 🌊</p>\n<p>|again</p>";
  assert.equal(step(before, "split"), after);
  assert.equal(step(after, "join"), before);
  assert.equal(step("<p>Hi 🌊|</p><p>again</p>", "next"), before);
  assert.equal(step("<p>Hi</p><p>|</p>", "join"), "<p>Hi|</p>");
});

for (const tag of ["ul", "ol"]) {
  test(tag + " Enter, unlist and rejoin", () => {
    const before = "<" + tag + "><li>A|</li>\n<li>B</li></" + tag + ">";
    const split = step(before, "split");
    assert.equal(split, before.replace("|", "</li><li>|"));
    const broken = step(split, "join");
    assert.equal(broken, before.replace("|</li>", "</li></" + tag + "><p>|</p><" + tag + ">"));
    assert.equal(step(split, "split"), broken);
    assert.equal(step(broken, "join"), before);
  });
}

test("HTML boundary commands refuse implicit tags, attributes and nonliteral contents", () => {
  for (const marked of ["<p>A<p>|B</p>", "<p>A</p><p id='b'>|B</p>",
    "<p>A</p><!--note--><p>|B</p>", "<ul><li>|&amp;</li></ul>"])
    assert.equal(step(marked, "join"), null);
});

test("HTML split puts the sibling on its own line when the element has one", () => {
  for (const nl of ["\n", "\r\n"]) {
    const item = "<ul>" + nl + "    <li>Old mill|</li>" + nl + "</ul>";
    assert.equal(step(item, "split"), item.replace("|", "</li>\n    <li>|"));
    const paragraph = "<main>" + nl + nl + "  <p>Old| mill</p>" + nl + "</main>";
    const split = step(paragraph, "split");
    assert.equal(split, paragraph.replace("|", "</p>\n  <p>|"));
    assert.equal(step(split, "join"), paragraph);
  }
  assert.equal(step("<div><p>A|B</p></div>", "split"), "<div><p>A</p><p>|B</p></div>");
});

test("HTML joins remove the whitespace between siblings", () => {
  assert.equal(step("<h2>Who</h2>\n<p>|</p>\n", "join"), "<h2>Who|</h2>\n");
  assert.equal(step("<ul>\n  <li>A</li>\n</ul>\n<p>|</p>\n", "join"), "<ul>\n  <li>A|</li>\n</ul>\n");
  assert.equal(step("<ul>\n  <li>A</li>\n</ul><p>|</p><ul>\n  <li>B</li>\n</ul>", "join"),
    "<ul>\n  <li>A|</li>\n  <li>B</li>\n</ul>");
});
