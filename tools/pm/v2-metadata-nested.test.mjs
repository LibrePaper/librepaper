import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const front = (body, newline = "\n") => `---\n${body}\n---\n\nBody text.\n`.replaceAll("\n", newline);
const metadata = snapshot => snapshot.fields.filter(field => field.yaml);
const texts = (source, format = "quarto") => metadata(parseDocument(source, format)).map(field => field.text);
/** Replace `before` inside the one metadata field that holds it. */
function edit(source, before, text, format = "quarto") {
  const snapshot = parseDocument(source, format), fields = metadata(snapshot).filter(item => item.text.includes(before));
  assert.equal(fields.length, 1, `one editable metadata field must hold ${before}`);
  const from = fields[0].text.indexOf(before);
  return planEdit(snapshot, { kind: "replace", id: fields[0].id, from, to: from + before.length, text });
}
/** The front matter holds an editable title and exactly this entry as one object. */
function protectedEntry(entry) {
  const source = front(`title: Old\n${entry}\ntoc: true`), [block] = parseDocument(source, "quarto").blocks;
  assert.deepEqual(texts(source), ["Old"], entry);
  assert.deepEqual(block.children.map(child => child.kind), ["heading", "opaque"], entry);
  assert.equal(source.slice(block.children[1].from, block.children[1].to), entry);
}

const authors = `title: "Paper"
author:
  - name: "Jane Doe" # lead
    orcid: 0000-0002-1825-0097
    email: jane@example.com
    url: https://janedoe.com
    corresponding: true
    degrees:
      - PhD
    role:
      - conceptualization: lead
      - methodology: supporting
    affiliations:
      - id: univ-a
        name: University A
        department: 'Statistics'
        postal-code: "98109-4631"
        country: USA
  - name:
      given: John
      family: Smith
      dropping-particle: von
    custom-info: "custom value"
    affiliations:
      - ref: univ-a
      - University B
toc: true`;
const names = ["Paper", "Jane Doe", "University A", "Statistics", "USA", "John", "Smith", "von", "University B"];

for (const format of ["markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
  test(`two detailed authors expose names only (${format}, ${newline.length})`, () => {
    const source = front(authors, newline), snapshot = parseDocument(source, format), [block] = snapshot.blocks;
    assert.deepEqual(texts(source, format), names);
    assert.deepEqual(block.children.map(child => child.kind), ["heading", ...Array(8).fill("metadata")]);
    // Ranges are whole native lines, in order and apart.
    assert.equal(source.slice(block.children[1].from, block.children[1].to), '  - name: "Jane Doe" # lead');
    assert.equal(source.slice(block.children[5].from, block.children[5].to), "      given: John");
    let cursor = block.from;
    for (const child of block.children) {
      assert.ok(child.from >= cursor && child.to > child.from);
      cursor = child.to;
    }
    assert.ok(cursor <= block.to);
    for (const name of names) assert.equal(edit(source, name, "Zebra of it", format).source, source.replace(name, "Zebra of it"));
  });
}
test("top-level text keys accept plain, quoted, block and list values", () => {
  const source = front(`subtitle: "Q3 results"
keywords:
  - data science
  - 'R & D'
description: A plain line # note
funding: |
  No specific funding.
  None at all.`);
  assert.deepEqual(texts(source), ["Q3 results", "data science", "R & D", "A plain line", "No specific funding.", "None at all."]);
  assert.equal(edit(source, "Q3 results", 'A "B": c').source, source.replace("Q3 results", 'A \\"B\\": c'));
  assert.equal(edit(source, "R & D", "Bayes' rule").source, source.replace("R & D", "Bayes'' rule"));
  assert.equal(edit(source, "data science", "a: b").source, source.replace("data science", '"a: b"'));
  assert.equal(edit(source, "None at all", "- x: y").source, source.replace("None at all", "- x: y"));
  assert.equal(edit(source, "A plain line", "a #b").source, source.replace("A plain line", '"a #b"'));
});
test("a plain value inside an author list is quoted when it would read as something else", () => {
  for (const line of ["author:\n  - name: Old # kept\n    email: a@b.c", "author:\n  name: Old\n  email: a@b.c",
    "author:\n- name:\n    family: Old\n  affiliations:\n  - B", "affiliations:\n  - id: x\n    name: Old"]) {
    const source = front(line);
    for (const text of ["", "name: Jane", "email:", "a #b", "- a", "-", "[a]", "{a: b}", "&a", "*a", "!a", "|", "no", "2024", "2024-01-15"]) {
      const plan = edit(source, "Old", text);
      assert.equal(plan.source, source.replace("Old", JSON.stringify(text)), JSON.stringify(text));
      assert.equal(plan.caret, source.indexOf("Old") + 1 + text.length);
    }
    for (const text of ["a\tb", "a\nb", "a\r\nb"]) assert.equal(edit(source, "Old", text), null);
    for (const text of ["a:b", "C#", "O'Neil", "Anne-Marie"]) assert.equal(edit(source, "Old", text).source, source.replace("Old", text));
  }
});
test("a nested value can be cleared, refilled and edited again", () => {
  const source = front("author:\n  - name: Old # kept\n    orcid: 0000-0001\n  - name: John", "\r\n");
  const cleared = edit(source, "Old", "");
  assert.equal(cleared.source, source.replace("Old", '""'));
  const snapshot = parseDocument(cleared.source, "quarto"), [first, second] = metadata(snapshot);
  assert.deepEqual([first.text, second.text], ["", "John"]);
  const refilled = planEdit(snapshot, { kind: "replace", id: first.id, from: 0, to: 0, text: "Jane: A" });
  assert.equal(refilled.source, source.replace("Old", '"Jane: A"'));
  assert.equal(edit(refilled.source, "A", "B").source, source.replace("Old", '"Jane: B"'));
});
test("a list may share its key's indentation and a dash may stand alone", () => {
  assert.deepEqual(texts(front("author:\n- name: Jane\n  affiliations:\n  - A\n  - name: B\n  email: a@b.c\n- name: John")),
    ["Jane", "A", "B", "John"]);
  assert.deepEqual(texts(front("author:\n  -\n    name: Jane\n    email:\n\n  -   name: John\n      city: Boston")), ["Jane", "John", "Boston"]);
});
test("readable keys below an unknown key stay hidden", () => {
  const source = front("author:\n  - name: Jane\n    metadata:\n      name: Internal\n      city: Nowhere");
  assert.deepEqual(texts(source), ["Jane"]);
  assert.deepEqual(texts(front("title: Old\nformat:\n  name: x\nname: y\ncity: z")), ["Old"]);
});
test("dates, identifiers, settings and unknown keys stay hidden", () => {
  const source = front("title: Old\ndate: 2024-01-15\ndoi: \"10.1234/x\"\nlang: fr\ncustom: Some words\nbibliography: refs.bib");
  assert.deepEqual(texts(source), ["Old"]);
  assert.deepEqual(parseDocument(source, "quarto").blocks[0].children.map(child => child.kind), ["heading"]);
});
test("anything the line scanner does not know keeps the whole entry one object", () => {
  for (const rest of [
    "    email: &a j@b.c", "    email: *a", "    email: !x j@b.c", // anchor, alias, tag
    "    affiliations: [A, B]", "    affiliations: {name: A}", "    <<: *a", // flow collections and merge
    "    note: some words\n      go on here", "    note:\n      words below", "    note: \"some\n      words\"", // several lines
    "    note: |\n      Text", "    note:\ta", "    note: a\tb", // nested block scalar and tabs
    "    name: Twice", "    note: a\n    note: b", // duplicate keys
    "      note: a", "   note: a", "    note:\n      a: 1\n     b: 2", "    - item", // odd indentation
    "    \"note\": a", "    ? note", "    # comment", "    note: a: b", "    note: \"a\" b",
  ]) protectedEntry(`author:\n  - name: Jane\n${rest}`);
  for (const entry of ["keywords: [a, b]", "subtitle: &a Text", "funding:\n  - source: X", "author:\n  - email: j@b.c"]) protectedEntry(entry);
});
test("a readable value that is not literal text keeps its entry one object", () => {
  for (const value of ["2024", "true", "~", '"J\\u00e9"']) protectedEntry(`author:\n  - name: Jane\n    department: ${value}`);
});
test("title, author and abstract keep their earlier results", () => {
  const source = front("title: 'Old' # t\nauthor:\n  - Jane\n  - \"John\"\nabstract: >-\n  One.\n\n  Two.");
  const snapshot = parseDocument(source, "quarto");
  assert.deepEqual(texts(source), ["Old", "Jane", "John", "One.", "Two."]);
  assert.deepEqual(snapshot.blocks[0].children.map(child => child.kind), ["heading", "metadata", "metadata", "metadata", "metadata"]);
  for (const entry of ["author:\n  - Jane\n  - 2020", "author:\n  - Jane\n    Doe", "author:\n  - Jane\n    - John", "author: [Jane, John]",
    "author:\n  Jane", "abstract:\n  Some words"]) protectedEntry(entry);
});
