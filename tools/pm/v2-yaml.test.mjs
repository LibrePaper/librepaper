import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { planHeading } from "../../web/src/lib/compiler-visual/source/headings.js";

const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixture = id => fixtures.find(item => item.id === id).source;
const front = (body, newline = "\n") => `---\n${body}\n---\n\nBody text.\n`.replaceAll("\n", newline);
const metadata = snapshot => snapshot.fields.filter(field => field.yaml);
/** Replace `before` inside the one metadata field that holds it. */
function edit(source, before, text, format = "quarto") {
  const snapshot = parseDocument(source, format), field = metadata(snapshot).find(item => item.text.includes(before));
  assert.ok(field, `no editable metadata field holds ${before}`);
  const from = field.text.indexOf(before);
  return planEdit(snapshot, { kind: "replace", id: field.id, from, to: from + before.length, text });
}
const protectedWhole = source => {
  const snapshot = parseDocument(source, "quarto");
  assert.equal(metadata(snapshot).length, 0);
  assert.equal(snapshot.blocks[0].kind, "opaque");
  assert.equal(snapshot.blocks[0].from, 0);
};

const real = [
  ["markdown.metadata.yaml-front-matter", ["A Study of Things", "Jane Doe"]],
  ["markdown.metadata.yaml-comment", ["Draft", "Jane Doe"]],
  ["markdown.metadata.yaml-author-list", ["Jane Doe", "John Roe"]],
  ["markdown.metadata.yaml-abstract", ["This paper studies the effect of things", "on the things that matter."]],
  ["markdown.metadata.yaml-multiline-string", ["A long title that is folded", "over two source lines", "A literal subtitle", "with a kept line break"]],
  ["quarto.metadata.subtitle", ["Quarterly Report", "Q3 results"]],
  ["quarto.metadata.abstract", ["Research Paper", "This is the abstract.", "It can span multiple lines."]],
  ["quarto.metadata.author-string", ["Jane Doe"]],
  ["quarto.metadata.author-list", ["Jane Doe", "John Smith"]],
  ["quarto.metadata.author-detail", ["Jane Doe"]],
  ["quarto.metadata.format-html", ["Notes"]],
  ["quarto.cell.params-metadata", ["Report"]],
];
for (const [id, texts] of real) for (const newline of ["\n", "\r\n"]) {
  test(`${id}: exact values and consecutive edits (${newline.length})`, () => {
    const format = id.split(".")[0], original = fixture(id).replaceAll("\n", newline);
    assert.deepEqual(metadata(parseDocument(original, format)).map(field => field.text), texts);
    for (const text of texts) {
      let source = original, current = text;
      for (const next of ["Zebra", "ZebraX", "Zebra of it all"]) {
        const at = source.indexOf(current), plan = edit(source, current, next, format);
        assert.ok(plan);
        assert.equal(plan.source, source.slice(0, at) + next + source.slice(at + current.length));
        assert.equal(plan.caret, at + next.length);
        source = plan.source; current = next;
      }
    }
  });
}
test("hidden keys never appear and stay byte for byte", () => {
  const source = front(`# lead\nformat:\n  html:\n    theme: [cosmo, "a: b"]\ntitle:   'Old'   # keep\nbibliography: refs.bib`, "\r\n");
  const snapshot = parseDocument(source, "quarto");
  assert.equal(snapshot.blocks[0].kind, "container");
  assert.deepEqual(snapshot.blocks[0].children.map(block => block.kind), ["heading"]);
  assert.deepEqual(snapshot.fields.filter(field => field.text).map(field => field.text), ["Old", "Body text."]);
  assert.equal(edit(source, "Old", "New").source, source.replace("Old", "New"));
});
test("double quotes escape only quotes and backslashes", () => {
  const source = front('title: "Old"');
  assert.equal(edit(source, "Old", 'a "b" \\c *d* e: f # g').source, front('title: "a \\"b\\" \\\\c *d* e: f # g"'));
  assert.equal(edit(source, "Old", " 2020 ").source, front('title: " 2020 "'));
  const escaped = front('title: "a \\"b\\" \\\\c"'), fields = metadata(parseDocument(escaped, "quarto"));
  assert.equal(fields.map(field => field.value ?? field.text).join(""), 'a "b" \\c');
  assert.equal(edit(escaped, "b", "new").source, escaped.replace("b", "new"));
  assert.equal(edit(escaped, '\\"', "").source, escaped.replace('\\"', ""));
});
test("single quotes double an apostrophe and stay editable afterwards", () => {
  const first = edit(front("title: 'Bayes rule'"), "Bayes", "Bayes'").source;
  assert.equal(first, front("title: 'Bayes'' rule'"));
  assert.deepEqual(metadata(parseDocument(first, "quarto")).map(field => field.value ?? field.text), ["Bayes", "'", " rule"]);
  assert.equal(edit(first, " rule", " \\*rule").source, front("title: 'Bayes'' \\*rule'"));
});
test("quoted values can be cleared and refilled", () => {
  for (const quote of ['"', "'"]) {
    const cleared = edit(front(`title: ${quote}Old${quote}`), "Old", "").source;
    assert.equal(cleared, front(`title: ${quote}${quote}`));
    assert.equal(edit(cleared, "", "New").source, front(`title: ${quote}New${quote}`));
  }
});
test("plain values quote text that YAML reads differently", () => {
  for (const line of ["title: Old", "author:\n  - Old", "author:\n- Old"]) {
    const source = front(line);
    for (const text of ["", "  ", "a: b", "a:", "a #b", "#a", "- a", "-a", "&a", "!a", "[a]", "{a}", "|", "> a", "'a'", '"a"', "%a", "@a",
      "null", "~", "True", "no", "Off", "N", "2020", "-1.5", "1e3", "0x1F", "12:30", "2024-01-15", ".5", ".inf"])
      assert.equal(edit(source, "Old", text).source, source.replace("Old", JSON.stringify(text)), JSON.stringify(text));
    for (const text of ["a\tb", "a\u0085b", "a\u2028b", "a\nb"])
      assert.equal(edit(source, "Old", text), null, JSON.stringify(text));
    for (const text of ["a:b", "C#", "It's \"fine\"", "Été 2020", "2020 census", "none"])
      assert.equal(edit(source, "Old", text).source, source.replace("Old", text));
  }
});
test("a word can be typed one key at a time after a plain value", () => {
  for (const tail of ["", " # note"]) {
    let source = front(`title: A Study${tail}`), caret = source.indexOf("Study") + 5;
    for (const key of " of it") {
      const snapshot = parseDocument(source, "quarto"), field = metadata(snapshot)[0], at = caret - field.from;
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at, text: key });
      assert.ok(plan, `refused ${JSON.stringify(key)}`);
      ({ source, caret } = plan);
    }
    assert.equal(source, front(`title: A Study of it${tail}`));
  }
});
test("block scalar lines keep their indentation and cannot vanish", () => {
  const source = front("abstract: >-\n    First line.\n\n    Second line.\ntoc: true");
  assert.equal(edit(source, "Second", "# a: 'b'").source, source.replace("Second", "# a: 'b'"));
  for (const text of ["", " Moved"]) assert.equal(edit(source, "First line.", text), null);
  for (const body of ["abstract: |2\n  Text", "abstract: |\n  Text\n    more", "abstract: |\n  Text\n\t\n"])
    assert.equal(metadata(parseDocument(front(body), "quarto")).length, 0);
});
test("split, join, marks, multiline paste and heading changes refuse", () => {
  const source = front("title: Old\nauthor: Jane\nabstract: |\n  # Text"), snapshot = parseDocument(source, "quarto");
  assert.equal(metadata(snapshot).length, 3);
  for (const { id, from } of metadata(snapshot)) {
    assert.equal(planEdit(snapshot, { kind: "split", id, from: 1 }), null);
    assert.equal(planEdit(snapshot, { kind: "join", id }), null);
    for (const mark of ["strong", "em"]) assert.equal(planEdit(snapshot, { kind: "mark", id, from: 0, to: 2, mark }), null);
    assert.equal(planEdit(snapshot, { kind: "replace", id, from: 0, to: 1, text: "a\r\nb" }), null);
    for (const level of [0, 1, 2]) assert.equal(planHeading(snapshot, { anchor: from + 1, head: from + 1 }, level), null);
  }
});
test("literal nested author forms keep names editable and control values protected", () => {
  const entries = [
    ["author:\n  - name: Jane\n    email: j@example.com", ["Jane"]],
    ["author:\n  name: Jane", ["Jane"]],
    ["author:\n  - Jane\n  - name: John", ["Jane", "John"]],
  ];
  for (const format of ["markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
    for (const [entry, names] of entries) {
      const source = front(`title: Old\n${entry}\ntoc: true`, newline);
      const fields = metadata(parseDocument(source, format));
      assert.deepEqual(fields.map(field => field.text), ["Old", ...names]);
      for (const name of names) {
        const edited = edit(source, name, "Changed", format);
        assert.equal(edited.source, source.replace(name, "Changed"));
        assert.equal(edit(edited.source, "Changed", "Revised", format).source, source.replace(name, "Revised"));
      }
      for (const protectedText of ["j@example.com", "toc: true"]) {
        const at = source.indexOf(protectedText);
        if (at >= 0) assert.equal(fields.some(field => field.from < at + protectedText.length && field.to > at), false, protectedText);
      }
    }
    const source = fixture("quarto.metadata.author-detail").replaceAll("\n", newline);
    const fields = metadata(parseDocument(source, format));
    for (const protectedText of ["jane@example.com", "https://janedoe.com", "0000-0000-0000-0000"]) {
      const at = source.indexOf(protectedText);
      assert.ok(at >= 0);
      assert.equal(fields.some(field => field.from < at + protectedText.length && field.to > at), false, protectedText);
    }
    assert.equal(edit(source, "Jane Doe", "Alex Doe", format).source, source.replace("Jane Doe", "Alex Doe"));
  }
});
test("unsupported title, author and abstract entries stay reachable objects", () => {
  for (const entry of ["author: [Jane, John]", "author: &a Jane", "author: *a",
    "author: !x Jane", 'author: "J\\u00e9"', "author: Jane\n  Doe", "author:", "author: 2020", 'author: "Jane\n  Doe"']) {
    const source = front(`title: Old\n${entry}\ntoc: true`), snapshot = parseDocument(source, "quarto");
    assert.deepEqual(metadata(snapshot).map(field => field.text), ["Old"]);
    const object = snapshot.blocks[0].children[1];
    assert.equal(object.kind, "opaque");
    assert.equal(source.slice(object.from, object.to), entry);
  }
});
test("malformed, ambiguous or unsupported front matter stays one object", () => {
  for (const body of ["title: A\ntitle: B", "title: A\ntoc: 1\ntoc: 2", "title: A\nnot a key", "title: A\n...", "title: A\n\ttoc: true", "toc: [a,\ntitle: A",
    'toc: "a\ntitle: A', "\ntitle: A", "? a\ntitle: A", "toc: true", "title: [A]", "title:"]) protectedWhole(front(body));
  for (const id of ["markdown.metadata.yaml-bibliography"]) protectedWhole(fixture(id));
  protectedWhole("---\ntitle: A\n\nBody");
  for (const format of ["latex", "typst"]) assert.equal(metadata(parseDocument(front("title: A"), format)).length, 0);
});

test("plain scalar promotion preserves comments, caret and a second edit", () => {
  for (const format of ["markdown", "quarto"]) for (const key of ["title", "author"]) {
    const source = front(`${key}: Old # retained`);
    const cleared = edit(source, "Old", "", format);
    assert.equal(cleared.source, front(`${key}: "" # retained`));
    assert.equal(cleared.caret, cleared.source.indexOf('""') + 1);
    const refill = edit(cleared.source, "", "A: B", format);
    assert.equal(refill.source, front(`${key}: "A: B" # retained`));
    assert.equal(refill.caret, refill.source.indexOf('" # retained'));
    assert.equal(edit(refill.source, "B", "C", format).source, front(`${key}: "A: C" # retained`));
    const promoted = edit(source, "Old", 'A: "B"', format);
    assert.equal(promoted.source, front(`${key}: ${JSON.stringify('A: "B"')} # retained`));
    assert.equal(promoted.caret, promoted.source.indexOf('" # retained'));
  }
});
test("Markdown metadata projects emphasis and protects code with native escapes", () => {
  const source = fixture("markdown.metadata.yaml-markdown-value");
  const parsed = parseDocument(source, "markdown");
  const styled = metadata(parsed).find(field => field.text === "styled");
  assert.ok(styled);
  assert.deepEqual(styled.marks, ["em"]);
  assert.equal(metadata(parsed).some(field => field.text.includes("`code`")), false);
  assert.equal(edit(source, "styled", "new").source, source.replace("styled", "new"));
  const initial = front('title: "Old"');
  const first = edit(initial, "Old", 'a "b" \\c *d* e: f # g');
  const second = edit(first.source, "d", "word");
  assert.equal(second.source, first.source.replace("*d*", "*word*"));
  assert.equal(metadata(parseDocument(second.source, "quarto")).find(field => field.text === "word").marks[0], "em");
  assert.equal(edit(second.source, "word", "next").source, second.source.replace("*word*", "*next*"));
});
