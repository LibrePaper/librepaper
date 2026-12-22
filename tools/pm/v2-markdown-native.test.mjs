import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const visible = parsed => parsed.fields.map(field => field.value ?? field.text).join("");
for (const format of ["markdown", "quarto"]) {
  test(`${format}: inline image is one protected range and surrounding prose edits stay exact`, () => {
    const image = '![small chart](figure.png){#fig-a width="60%"}', source = `Before ${image} after.`;
    const parsed = parseDocument(source, format), atom = parsed.blocks[0].inline.find(item => item.kind === "opaque");
    assert.equal(source.slice(atom.from, atom.to), image);
    assert.equal(visible(parsed), "Before  after.");
    const field = parsed.fields.find(field => field.text.includes("after")), at = field.text.indexOf("after");
    const plan = planEdit(parsed, { kind: "replace", id: field.id, from: at, to: at + 5, text: "later" });
    assert.equal(plan.source, source.replace("after", "later"));
  });
  test(`${format}: standalone figure caption remains literal prose`, () => {
    const source = '![Scatter plot](figure.png){#fig-a width="60%"}', parsed = parseDocument(source, format);
    assert.equal(parsed.blocks[0].role, "figure");
    assert.equal(visible(parsed), "Scatter plot");
    const field = parsed.fields[0], plan = planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 7, text: "Changed" });
    assert.equal(plan.source, source.replace("Scatter", "Changed"));
  });
  test(`${format}: links retain editable labels, exact addresses and protected definitions`, () => {
    const source = 'See [manual][book] and [site](https://example.test "Title").\n\n[book]: https://example.test/manual';
    let parsed = parseDocument(source, format);
    assert.equal(visible(parsed).includes("https:"), false);
    assert.equal(visible(parsed).includes("manual"), true);
    const field = parsed.fields.find(field => field.text === "manual");
    const plan = planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 6, text: "guide" });
    assert.equal(plan.source, source.replace("[manual]", "[guide]"));
    parsed = parseDocument(plan.source, format);
    assert.equal(parsed.fields.some(field => field.text === "guide"), true);
  });
  test(`${format}: structural markers and heading suffixes are hidden without hiding prose`, () => {
    const source = '## Methods ##\n\nResults\n=======\n\na. First item\n* Other item\n: Definition\n| Verse line\n\nText {#text .class}\n\n__Strong__ and ~~deleted~~ and ==marked==.';
    const parsed = parseDocument(source, format), text = visible(parsed);
    for (const literal of ["Methods", "Results", "First item", "Other item", "Definition", "Verse line", "Strong", "deleted", "marked"]) assert.equal(text.includes(literal), true, literal);
    for (const syntax of ["##", "=======", "a.", "* ", ": ", "| ", "#text", "__", "~~", "=="]) assert.equal(text.includes(syntax), false, syntax);
    assert.deepEqual(parsed.fields.find(field => field.text === "Strong").marks, ["strong"]);
  });
  test(`${format}: indented code, footnotes, raw blocks and multiline shortcodes stay bounded`, () => {
    for (const object of ['    let secret = 1;\n    secret++;', '<section>\nSecret HTML\n</section>', '\\begin{tikzpicture}\nSecret drawing\n\\end{tikzpicture}', '{{< video url\ntitle="Secret title"\n>}}']) {
      const parsed = parseDocument(`${object}\n\nFollowing paragraph.`, format);
      assert.equal(visible(parsed).includes("Secret"), false);
      assert.equal(visible(parsed).includes("Following paragraph."), true);
    }
  });
  test(`${format}: inline comments and unmatched punctuation do not swallow later prose`, () => {
    const source = '> [Appendix D][devtools]<!-- ignore -->). The Rust team has notes.\n\nFollowing paragraph.\n\n[devtools]: https://example.test';
    const parsed = parseDocument(source, format), text = visible(parsed);
    assert.equal(text.includes("Appendix D"), true);
    assert.equal(text.includes("). The Rust team has notes."), true);
    assert.equal(text.includes("Following paragraph."), true);
    assert.equal(text.includes("ignore"), false);
    assert.equal(parsed.blocks.some(block => block.kind === "opaque" && block.from === 0), false);
  });
  test(`${format}: pipe tables without outer pipes retain literal cells`, () => {
    const parsed = parseDocument('Name | Value\n:---- | ----:\nAlpha | 1\nBeta | 22', format);
    assert.equal(parsed.blocks[0].kind, "table");
    assert.deepEqual(parsed.fields.map(field => field.text), ["Name", "Value", "Alpha", "1", "Beta", "22"]);
  });
  test(`${format}: named entities and native code fences stay protected`, () => {
    const parsed = parseDocument('A &amp; B &#169; C ``code ` inside`` after.', format);
    assert.equal(visible(parsed), "A & B © C  after.");
    assert.equal(parsed.fields.some(field => field.text === "&amp;" && field.value === "&"), true);
  });
}

for (const format of ["markdown", "quarto"]) test(`${format}: footnote bodies and list continuations remain authored prose`, () => {
  const source = '[^note]: Authored note.\n    Continued note.\n\n- A **value** is a state.\n    It can change.\n    It stays measured.\n\nAfter.';
  const text = visible(parseDocument(source, format));
  for (const literal of ["Authored note.", "Continued note.", "It can change.", "It stays measured.", "After."]) assert.equal(text.includes(literal), true, literal);
  assert.equal(text.includes("[^note]:"), false);
});
for (const format of ["markdown", "quarto"]) test(`${format}: same-line empty HTML anchor does not consume later paragraphs`, () => {
  const source = '<a id="first"></a>\n\nFirst prose.\nContinuation prose.\n\n<a id="second"></a>\n\nSecond prose.';
  const parsed = parseDocument(source, format);
  assert.equal(source.slice(parsed.blocks[0].from, parsed.blocks[0].to), '<a id="first"></a>');
  for (const literal of ["First prose.", "Continuation prose.", "Second prose."]) assert.equal(visible(parsed).includes(literal), true);
});
