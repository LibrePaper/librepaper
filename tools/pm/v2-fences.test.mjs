import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";

const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const newlines = [["LF", "\n"], ["CRLF", "\r\n"]];
const around = block => `Before.\n\n${block}\n\nAfter.\n`;
// Blank fields are left out: how many empty paragraphs follow a block is tested elsewhere.
const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text).filter(text => text.trim());
function objects(snapshot) {
  const found = [];
  const visit = block => {
    if (block.kind === "opaque") found.push(block);
    for (const child of [...block.inline || [], ...block.children || []]) visit(child);
  };
  snapshot.blocks.forEach(visit);
  return found;
}
const spellings = (source, snapshot) => objects(snapshot).map(block => source.slice(block.from, block.to));
/** Replace one unique phrase and require every other byte to stay. */
function edit(source, format, target) {
  const at = source.indexOf(target), snapshot = parseDocument(source, format);
  assert.equal(at >= 0 && source.indexOf(target, at + 1) < 0, true, `${target} is unique`);
  const field = snapshot.fields.find(field => field.from <= at && field.to >= at + target.length);
  assert.ok(field, `${target} is editable`);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + target.length, text: "New words" });
  const expected = source.slice(0, at) + "New words" + source.slice(at + target.length);
  assert.equal(plan?.source, expected);
  assert.equal(parseDocument(expected, format).fields.some(field => field.from <= at && field.text.includes("New words")), true, "the edit stays editable");
}
/** The whole expected projection of a document: its protected spellings and its visible text. */
function check(format, source, protectedParts, text) {
  for (const [name, newline] of newlines) {
    const native = source.replaceAll("\n", newline), snapshot = parseDocument(native, format);
    assert.deepEqual(spellings(native, snapshot), protectedParts.map(part => part.replaceAll("\n", newline)), `${name}: ${source}`);
    assert.deepEqual(visible(snapshot), text, `${name}: ${source}`);
    for (const target of text) edit(native, format, target);
  }
}

for (const [id, object, sides] of [
  ["quarto.cell.in-list", "```{r}\n   #| echo: false\n   1 + 1\n   ```", ["First step.", "Second step.", "After stays."]],
  ["markdown.list.item-with-code", "```bash\n    pip install example\n    ```", ["Install the package:", "Run it.", "After stays."]],
  ["typst.list.with-code-item", "```python\n  print(\"hello\")\n  ```", ["Run the script below:", "Then check the output.", "After stays."]],
  ["quarto.crossref.eq-display", "$$\ny = \\beta_0 + \\beta_1 x + \\varepsilon\n$$ {#eq-model}", ["The model is given by", "After stays."]],
  ["quarto.crossref.eq-aligned", "$$\n\\begin{aligned}\na &= b + c \\\\\nd &= e\n\\end{aligned}\n$$ {#eq-system}", ["Before stays.", "After stays."]],
  ["markdown.block-quote.with-code", "> ```python\n> print(\"quoted code\")\n> ```", ["Example:", "After stays."]],
]) for (const [name, newline] of newlines) test(`${id} ${name}: exact protected range between editable text`, () => {
  const fixture = fixtures.find(item => item.id === id);
  assert.ok(fixture, id);
  const source = fixture.source.replaceAll("\n", newline), native = object.replaceAll("\n", newline);
  const from = source.indexOf(native), to = from + native.length, snapshot = parseDocument(source, fixture.format);
  assert.equal(from >= 0, true);
  assert.equal(objects(snapshot).some(block => block.from === from && block.to === to), true);
  assert.equal(snapshot.fields.some(field => field.from < to && field.to > from), false);
  for (const target of ["Before stays.", ...sides]) edit(source, fixture.format, target);
});

for (const format of ["markdown", "quarto"]) test(`${format}: a fence closes on a bare run of its own character, at least as long, indented at most three spaces`, () => {
  for (const block of [
    "```r\nx\n```",
    "```r\nx\n`````",
    "```r\nx\n   ```",
    "  ```r\n  x\n```",
    "```r\nx\n```  ",
    "~~~\nx\n~~~~",
    "````\nx\n```\ny\n````",
    "~~~\n```\nx\n~~~",
    "```\nx\n```r\ny\n```",
    "```\nx\n    ```\ny\n```",
  ]) check(format, around(block), [block.trimStart()], ["Before.", "After."]);
});
test("typst: raw text closes at any indentation and keeps its label", () => {
  for (const block of ["```py\nx\n```", "```py\nx\n`````", "  ```py\n  x\n        ```", "````\nx\n```\ny\n````", "```py\nx\n``` <lst:x>"]) {
    check("typst", around(block), [block.trimStart()], ["Before.", "After."]);
  }
});
for (const format of ["markdown", "quarto", "typst"]) {
  test(`${format}: a run closed on its own line opens no fence`, () => {
    for (const target of ["Before.", "After."]) edit(around("```a``` words"), format, target);
  });
  test(`${format}: an unclosed fence runs to the end of the document at top level only`, () => {
    check(format, "Before.\n\n```\nx\n\nStill code.\n", ["```\nx\n\nStill code.\n"], ["Before."]);
    check(format, "- Item.\n\n  ```\n  x\n\n  y\n\n- Next.\n\nAfter.\n", ["```\n  x\n\n  y"], ["Item.", "Next.", "After."]);
  });
}
test("latex: three backticks are quotation marks, not a fence", () => {
  edit("```Nested' quote''\n\nAfter.\n", "latex", "After.");
});

for (const format of ["markdown", "quarto"]) {
  test(`${format}: list items continue after protected blocks`, () => {
    for (const block of ["```\n    x\n    ```", "~~~\n    x\n    ~~~", "$$\n    x\n    $$", "$$x$$"]) {
      check(format, `1. Item.\n\n    ${block}\n\n    More text.\n\n    - Inner.\n2. Next.\n`, [block], ["Item.", "More text.", "Inner.", "Next."]);
    }
    const source = "- Item.\n\n```\nx\n```\n\n    secret\n\nAfter.\n";
    assert.deepEqual(visible(parseDocument(source, format)), ["Item.", "After."], "an unindented fence ends the list");
  });
  test(`${format}: an unclosed fence stays inside its nested item or quote`, () => {
    check(format, "- Outer.\n    - Inner.\n\n      ```\n      x\n    - Sibling.\n", ["```\n      x"], ["Outer.", "Inner.", "Sibling."]);
    check(format, "> ```\n> x\n\nAfter.\n", ["> ```\n> x"], ["After."]);
    check(format, "> ```\n> x\nAfter.\n", ["> ```\n> x"], ["After."]);
  });
  test(`${format}: quoted code is one protected block between editable quoted paragraphs`, () => {
    for (const code of [
      "> ```r\n> secret\n> ```",
      "> ~~~\n> secret\n> ~~~~",
      "> ````\n> ```\n> secret\n> ````",
      ">    ```r\n>    secret\n>\n>    ```",
      "> > ```r\n> > secret\n> > ```",
    ]) for (const [name, newline] of newlines) {
      const source = `> First.\n>\n${code}\n>\n> Second.\n\nAfter.\n`.replaceAll("\n", newline), native = code.replaceAll("\n", newline);
      const snapshot = parseDocument(source, format), from = source.indexOf(native), to = from + native.length;
      const owner = objects(snapshot).find(block => block.from === from);
      assert.equal(owner?.to, to, `${name}: ${code}`);
      assert.equal(owner.text, native);
      assert.equal(snapshot.fields.some(field => field.from < to && field.to > from), false);
      for (const target of ["First.", "Second.", "After."]) edit(source, format, target);
    }
  });
  test(`${format}: display math owns its label and attributes`, () => {
    for (const block of ["$$\nx\n$$ {#eq-a}", "$$\nx\n$$ {#eq-a .wide key=\"v\"}", "$$x$$ {#eq-a}", "  $$\n  x\n  $$ {#eq-a}"]) {
      check(format, around(block), [block.trimStart()], ["Before.", "After."]);
      const [owner] = objects(parseDocument(around(block), format));
      assert.equal(owner.text, block.trimStart().split(" {")[0], "the displayed formula leaves out the label");
    }
  });
}
for (const format of ["markdown", "quarto", "latex"]) {
  test(`${format}: display math closes wherever its delimiter is`, () => {
    for (const block of ["$$\nx\n$$", "  $$\n  x\n  $$", "$$\nx $$"]) check(format, around(block), [block.trimStart()], ["Before.", "After."]);
    const source = around("$$\nx\n$$ where it holds.");
    assert.deepEqual(spellings(source, parseDocument(source, format)), ["$$\nx\n$$"]);
    edit(source, format, "where it holds.");
  });
  test(`${format}: unclosed display math ends at the first blank line`, () => {
    check(format, around("$$\nx + y"), ["$$\nx + y"], ["Before.", "After."]);
    check(format, around("$$\nx\n\nBetween.\n\n$$\ny\n$$"), ["$$\nx", "$$\ny\n$$"], ["Before.", "Between.", "After."]);
  });
}
test("typst: display math keeps its label, trailing prose and bounds", () => {
  check("typst", around("$\n  x\n$"), ["$\n  x\n$"], ["Before.", "After."]);
  check("typst", around("  $\n  x\n  $"), ["  $\n  x\n  $"], ["Before.", "After."]);
  check("typst", around("$\nx\n$ <eq:a>"), ["$\nx\n$ <eq:a>"], ["Before.", "After."]);
  check("typst", around("$\nx + y"), ["$\nx + y"], ["Before.", "After."]);
  const source = around("$\nx\n$ where it holds.");
  assert.deepEqual(spellings(source, parseDocument(source, "typst")), ["$\nx\n$"]);
  edit(source, "typst", "where it holds.");
});
for (const [format, token] of [["markdown", "$$"], ["quarto", "$$"], ["typst", "$"]]) {
  test(`${format}: unclosed display math does not take the next list item`, () => {
    check(format, `- Item.\n  ${token}\n  x\n- Next.\n\nAfter.\n`, [`${token}\n  x`], ["Item.", "Next.", "After."]);
  });
}

test("quarto: a cell in a list exposes its caption up to three spaces deep and is protected below that", () => {
  const cell = indent => `1. Item.\n\n${indent}\`\`\`{r}\n${indent}#| fig-cap: "Cap"\n${indent}plot(x)\n${indent}\`\`\`\n\n2. Next.\n`;
  check("quarto", cell("   "), ["```{r}\n   #| fig-cap: \"", "\"\n   plot(x)\n   ```"], ["Item.", "Cap", "Next."]);
  check("quarto", cell("    "), ["```{r}\n    #| fig-cap: \"Cap\"\n    plot(x)\n    ```"], ["Item.", "Next."]);
});
