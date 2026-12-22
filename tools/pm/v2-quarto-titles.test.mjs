import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const front = (body, newline = "\n") => `---\n${body}\n---\n\nBody text.\n`.replaceAll("\n", newline);
const metadata = snapshot => snapshot.fields.filter(field => field.yaml);
const texts = (source, format = "quarto") => metadata(parseDocument(source, format)).map(field => field.value ?? field.text);
/** Replace `before` inside the one metadata field that holds it. */
function edit(source, before, text) {
  const snapshot = parseDocument(source, "quarto"), fields = metadata(snapshot).filter(item => item.text.includes(before));
  assert.equal(fields.length, 1, `one editable metadata field must hold ${before}`);
  const from = fields[0].text.indexOf(before);
  return planEdit(snapshot, { kind: "replace", id: fields[0].id, from, to: from + before.length, text });
}
const part = value => front(`book:\n  chapters:\n    - index.qmd\n    - part: ${value}\n      chapters:\n        - design.qmd`);
const section = value => front(`website:\n  sidebar:\n    contents:\n      - section: ${value}\n        contents:\n          - intro.qmd`);
const styles = [value => value, value => `"${value}"`, value => `'${value}'`];

for (const [id, text] of [
  ["quarto.revealjs.footer", "Acme Corp. Confidential"], ["quarto.website.sidebar", "Guide"],
  ["quarto.book.part", "Methods"], ["quarto.metadata.project-type-book", "My Book"],
]) for (const newline of ["\n", "\r\n"]) for (const style of styles) test(`${id}: one field, edits keep every other byte (${style("x")}, ${newline.length})`, () => {
  const { source: original } = fixtures.find(item => item.id === id);
  let source = original.replace(`"${text}"`, style(text)).replaceAll("\n", newline), current = text;
  for (const next of ["Zebra", "ZebraX", "Zebra of it all"]) {
    const snapshot = parseDocument(source, "quarto"), [block] = snapshot.blocks;
    assert.deepEqual(texts(source), [current]);
    assert.deepEqual(block.children.map(child => child.kind), ["metadata"]);
    const at = source.indexOf(current), plan = edit(source, current, next);
    assert.equal(plan?.source, source.slice(0, at) + next + source.slice(at + current.length));
    assert.equal(plan.caret, at + next.length);
    source = plan.source; current = next;
  }
});
const mixed = `title: Old
website:
  title: Site
  sidebar:
    - id: one
      title: Sidebar title
      contents:
      - section: Guide # kept
        contents:
        - section: "Deep"
          contents:
            - text: Link text
              href: deep.qmd
        - section: setup/install.qmd
      - section: 'Last'
book:
  title: My Book
  footer: None
  chapters:
    - part: One
      chapters:
        - a.qmd
    - part: two.qmd
    - part: Three
format:
  revealjs:
    footer: Foot
    title: Slides
  html:
    footer: Page`;
test("several parts and nested sections each have a field, and files stay hidden", () => {
  const source = front(mixed);
  assert.deepEqual(texts(source), ["Old", "Guide", "Deep", "Last", "My Book", "One", "Three", "Foot"]);
  for (const text of ["Guide", "Deep", "Last", "One", "Three", "Foot"]) assert.equal(edit(source, text, "Zebra").source, source.replace(text, "Zebra"));
});
test("the same keys on other paths stay hidden", () => {
  for (const body of ["website:\n  title: A", "website:\n  footer: A", "website:\n  section: A", "website:\n  sidebar:\n    title: A\n    section: A",
    "website:\n  sidebar:\n    contents:\n      section: A", "website:\n  navbar:\n    contents:\n      - section: A", "website:\n  sidebar:\n    contents:\n      - section:\n          - A",
    "website:\n  sidebar:\n    contents:\n      - part: A\n      - title: A", "book:\n  part: A", "book:\n  chapters:\n    part: A", "book:\n  appendices:\n    - part: A",
    "book:\n  chapters:\n    - title: A\n    - section: A", "book:\n  sub:\n    title: A", "book:\n  title:\n    - A", "format:\n  footer: A", "format:\n  html:\n    footer: A",
    "format:\n  revealjs:\n    logo: A\n    sub:\n      footer: A", "project:\n  title: A", "footer: A", "part: A", "section: A", "format: revealjs", "website: A", "book: |\n  A"]) {
    const source = front(`title: Old\n${body}`);
    assert.deepEqual(texts(source), ["Old"], body);
    assert.deepEqual(parseDocument(source, "quarto").blocks[0].children.map(child => child.kind), ["heading"], body);
  }
});
test("file names, paths and addresses never appear as titles", () => {
  for (const name of ["methods.qmd", "METHODS.QMD", "a b.Rmd", "notes.md", "x.ipynb", "x.HTML", "script.R", "x.qmd#sec-one", "x.qmd?print=1", "x.qmd#a b", "chapters/methods", "./my notes",
    "../a", "/a b", "chapters\\methods", "https://example.org", "www.example.org", "mailto:a@b.c"]) {
    for (const wrap of [part, section]) for (const style of styles) {
      // A backslash is an escape in double quotes.
      const value = style === styles[1] ? name.replaceAll("\\", "\\\\") : name;
      const source = wrap(style(value)).replace("---\n", "---\ntitle: Old\n");
      assert.deepEqual(texts(source), ["Old"], source);
    }
  }
  for (const value of ['"  methods.qmd "', "  methods.qmd # note", "' it''s.md'"]) assert.deepEqual(texts(part(value).replace("---\n", "---\ntitle: Old\n")), ["Old"]);
});
test("ordinary titles with dots and slashes stay editable", () => {
  for (const name of ["Methods 2.0", "R vs. Python", "A/B testing", "Node.js", "Using qmd files", "Dr. Smith", "Part 1.2. Data"]) {
    for (const wrap of [part, section]) for (const style of styles) {
      assert.deepEqual(texts(wrap(style(name))), [name]);
      assert.equal(edit(wrap(style("Old")), "Old", name).source, wrap(style(name)));
    }
  }
});
test("no edit can turn a title into a file name", () => {
  for (const wrap of [part, section]) for (const style of styles) {
    const refuse = (value, before, text) => assert.equal(edit(wrap(style(value)), before, text), null, `${style(value)} ${before} -> ${text}`);
    refuse("methods.qm", "qm", "qmd"); // the last letter
    refuse("methodsqmd", "sqmd", "s.qmd"); // a dot in the middle
    refuse("methods.qmd draft", " draft", ""); // a deleted suffix
    refuse("methods.qmd draft", "draft", ""); // only an edge space is left
    refuse("my notes.mdx2", "2", "");
    refuse("a /b", " ", "");
    for (const text of ["intro.qmd", " intro.QMD ", "a/b", "https://example.org", "x.md#part", "a: b.qmd", "# x.md", "- x.md"]) refuse("Old", "Old", text);
  }
  // Quoting a plain title for YAML does not skip the test, and a quoted title can be cleared but not refilled with a file.
  assert.equal(edit(part("Old"), "Old", "a: b").source, part('"a: b"'));
  assert.equal(edit(part('"a: b.qm"'), "qm", "qmd"), null);
  const cleared = edit(part("Old"), "Old", "").source;
  assert.equal(cleared, part('""'));
  const snapshot = parseDocument(cleared, "quarto"), [field] = metadata(snapshot);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "x.qmd" }), null);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" }).source, part('"New"'));
  // Escapes and marks split a value into fields, but the test reads all of it.
  assert.equal(edit(part(`'it''s notes.m'`), "notes.m", "notes.md"), null);
  assert.equal(edit(part("My *new* notes"), " notes", ".qmd"), null);
});
test("a footer and a book title are always text", () => {
  const source = front("format:\n  revealjs:\n    footer: Old foot\nbook:\n  title: Old book");
  assert.equal(edit(source, "Old foot", "example.org/talk.html").source, source.replace("Old foot", "example.org/talk.html"));
  assert.equal(edit(source, "Old book", "Input/Output").source, source.replace("Old book", "Input/Output"));
});
test("a settings block with unusual lines stays hidden and costs nothing else", () => {
  for (const rest of ["  x: &a b", "  x: *a", "  x: !t b", "  x: [a, b]", "  x: {a: b}", "  title: Twice", "  x: a\tb", "  x: |\n    b", "  x: a\n    b", "  x:\n    a: 1\n   b: 2", "  # note", "  <<: *a"]) {
    const source = front(`title: Old\nbook:\n  title: Hidden\n  chapters:\n    - part: Hidden\n${rest}\nauthor: Jane`);
    const snapshot = parseDocument(source, "quarto");
    assert.deepEqual(texts(source), ["Old", "Jane"], rest);
    assert.deepEqual(snapshot.blocks[0].children.map(child => child.kind), ["heading", "metadata"], rest);
    assert.equal(edit(source, "Old", "New").source, source.replace("Old", "New"));
  }
  for (const body of ["book:\n  title: A\n  x: [a]", "website:\n  title: A", "format: html", "format:\n  html:\n    toc: true", 'book:\n  chapters:\n    - part: "intro.qmd"']) {
    const source = front(body), [block] = parseDocument(source, "quarto").blocks;
    assert.deepEqual(texts(source), []);
    assert.equal(block.kind, "opaque", body);
    assert.equal(block.from, 0);
  }
});
test("ordinary Markdown keeps project settings protected", () => {
  const settings = [["quarto.revealjs.footer", "Acme Corp. Confidential"], ["quarto.website.sidebar", "Guide"],
    ["quarto.book.part", "Methods"], ["quarto.metadata.project-type-book", "My Book"]];
  for (const [id, text] of settings) for (const newline of ["\n", "\r\n"]) {
    const source = fixtures.find(item => item.id === id).source.replaceAll("\n", newline);
    const [block] = parseDocument(source, "markdown").blocks;
    // Front matter with nothing but settings stays one object up to its closing line.
    assert.deepEqual(texts(source, "markdown"), []);
    assert.equal(block.kind, "opaque");
    assert.equal(source.slice(block.from, block.to), source.slice(0, source.indexOf("---", 3) + 3));
    assert.deepEqual(texts(source), [text]);
  }
  const source = front(`${mixed}\nauthor: Jane`), snapshot = parseDocument(source, "markdown"), [block] = snapshot.blocks;
  assert.deepEqual(metadata(snapshot).map(field => field.text), ["Old", "Jane"]);
  assert.deepEqual(block.children.map(child => [child.kind, source.slice(child.from, child.to)]), [["heading", "title: Old"], ["metadata", "author: Jane"]]);
  const [title, author] = metadata(snapshot);
  assert.equal(planEdit(snapshot, { kind: "replace", id: title.id, from: 0, to: 3, text: "New" }).source, source.replace("title: Old", "title: New"));
  assert.equal(planEdit(snapshot, { kind: "replace", id: author.id, from: 0, to: 4, text: "Zoe" }).source, source.replace("author: Jane", "author: Zoe"));
  assert.deepEqual(texts(source), ["Old", "Guide", "Deep", "Last", "My Book", "One", "Three", "Foot", "Jane"]);
});
