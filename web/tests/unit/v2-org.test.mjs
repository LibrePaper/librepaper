import assert from "node:assert/strict";
import test from "node:test";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../src/lib/compiler-visual/source/model.js";

await loadOrgSyntaxForTests();

const source = [
  "#+TITLE: Explore Org",
  "#+AUTHOR: LibrePaper",
  "#+OPTIONS: toc:nil",
  "",
  "* A heading",
  "Ordinary *bold* /italic/ and =code= or ~more~ with $x$.",
  "",
  "#+CAPTION: A figure",
  "#+ATTR_HTML: :width 60%",
  "[[file:plot.svg]]",
  "",
  "| Header | Value |",
  "|--------+-------|",
  "| =cell= | Two   |",
  "#+TBLFM: $2=$1",
  "",
  "#+begin_src python",
  "print('hello')",
  "#+end_src",
  "",
  "- A list item",
  "",
  "#+begin_example",
  "  * This stays source",
  "#+end_example",
  "",
].join("\r\n");

test("Org maps shared syntax nodes to editable fields and protected native objects", () => {
  const snapshot = parseDocument(source, "org");
  const [header] = snapshot.blocks;
  const heading = snapshot.blocks.find(block => block.kind === "heading");
  const body = snapshot.blocks.find(block => block.kind === "prose");
  const figure = snapshot.blocks.find(block => block.role === "figure");
  const table = snapshot.blocks.find(block => block.kind === "table");
  const listing = snapshot.blocks.find(block => block.presentation === "org-source");

  assert.equal(header.role, "front-matter");
  assert.deepEqual(header.children.map(block => block.role ?? block.presentation), ["title", "author", "preamble"]);
  assert.equal(heading.inline[0].text, "A heading");
  const codeFields = body.inline.filter(item => item.marks?.includes("code"));
  assert.deepEqual(codeFields.map(item => item.text), ["code", "more"]);
  assert.deepEqual(codeFields.map(({ extents: [{ from, to }] }) => source.slice(from, to)), ["=code=", "~more~"]);
  const bold = body.inline.find(item => item.text === "bold");
  assert.deepEqual(bold.marks, ["strong"]);
  assert.equal(source.slice(bold.extents[0].from, bold.extents[0].to), "*bold*");
  assert.ok(body.inline.some(item => item.kind === "opaque" && item.text === "$x$"));
  assert.match(source.slice(figure.from, figure.to), /file:plot\.svg/);
  assert.equal(figure.children[0].inline[0].text, "A figure");
  assert.deepEqual(table.children.map(row => row.children.map(cell => cell.header)), [[true, true], [false, false]]);
  const codeCell = table.children[1].children[0].inline[0];
  assert.equal(codeCell.text, "cell");
  assert.deepEqual(codeCell.marks, ["code"]);
  assert.match(source.slice(table.from, table.to), /#\+TBLFM:/);
  assert.match(source.slice(listing.from, listing.to), /print\('hello'\)/);
  assert.ok(snapshot.blocks.some(block => block.kind === "item" && block.inline[0].text === "A list item"));
  assert.ok(snapshot.blocks.some(block => block.kind === "opaque" && block.text.includes("#+begin_example")));
  for (const [index, field] of snapshot.fields.entries()) {
    assert.equal(source.slice(field.from, field.to), field.text);
    if (index) assert.ok(snapshot.fields[index - 1].to <= field.from, "editable fields must be disjoint");
  }
});

test("Org edits preserve exact directive, wrapper, and table syntax", () => {
  for (const [before, replacement] of [
    ["Explore Org", "Discover Org"], ["A figure", "The figure"], ["bold", "strong"], ["Two", "Three"],
    ["code", "new code"], ["more", "raw text"], ["cell", "code cell"],
  ]) {
    const snapshot = parseDocument(source, "org");
    const field = snapshot.fields.find(field => field.text === before);
    assert.ok(field, before);
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: replacement });
    assert.equal(plan?.source, source.replace(before, replacement));
    assert.deepEqual(plan.changes, [{ from: field.from, to: field.to, expected: before, insert: replacement }]);
  }
});

test("splitting Org prose at either boundary leaves an editable empty paragraph", () => {
  for (const [native, from, separated, caret, typed] of [
    ["Prose.", 0, "\n\nProse.", 2, "\n\nNew Prose."],
    ["Prose.", 6, "Prose.\n\n", 8, "Prose.\n\nNew "],
    ["First.\r\n\r\nNext.", 6, "First.\r\n\r\n\r\n\r\nNext.", 10, "First.\r\n\r\nNew \r\n\r\nNext."],
  ]) {
    const snapshot = parseDocument(native, "org");
    const { id } = snapshot.fields[0];
    const split = planEdit(snapshot, { kind: "split", id, from });
    assert.equal(split?.source, separated);
    assert.equal(split.caret, caret);
    const fresh = parseDocument(split.source, "org");
    const field = fresh.fields.find(field => field.from === caret);
    assert.ok(field, "the split caret must stay editable");
    const edit = planEdit(fresh, { kind: "replace", id: field.id, from: 0, to: 0, text: "New " });
    assert.equal(edit?.source, typed);
    assert.deepEqual(edit.changes, [{ from: caret, to: caret, expected: "", insert: "New " }]);
  }
});

test("Org checkbox text edits preserve the native checkbox and list marker", () => {
  const native = "  2.\t[-]  First\r\n";
  const snapshot = parseDocument(native, "org");
  const [item] = snapshot.blocks;
  assert.deepEqual(item.task, { box: "-", boxAt: native.indexOf("[-]") + 1, format: "org" });
  assert.equal(item.inline.length, 1);
  const [field] = item.inline;
  assert.equal(field.text, "First");
  const edit = text => planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text });
  assert.deepEqual(edit("Next")?.changes, [{ from: field.from, to: field.to, expected: "First", insert: "Next" }]);
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 2 }), null);
});

test("Enter continues an Org task or bullet and exits from its empty last item", () => {
  for (const [native, prefix, newline, box] of [
    ["- [X] First", "- [ ] ", "\n", " "],
    ["- First\r\n", "- ", "\r\n", undefined],
  ]) {
    const body = native.trimEnd();
    const original = parseDocument(native, "org");
    const [field] = original.fields;
    const split = planEdit(original, { kind: "split", id: field.id, from: field.text.length });
    assert.equal(split?.source, body + newline + prefix + native.slice(body.length));
    const next = parseDocument(split.source, "org");
    const items = next.blocks.filter(block => block.kind === "item");
    assert.equal(items.length, 2);
    assert.equal(items[1].task?.box, box);
    const [empty] = items[1].inline;
    assert.equal(empty.text, "");
    assert.equal(empty.from, split.caret);
    assert.equal(empty.to, split.caret);
    const typed = planEdit(next, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Second" });
    assert.equal(typed?.source, body + newline + prefix + "Second" + native.slice(body.length));
    const exit = planEdit(next, { kind: "split", id: empty.id, from: 0 });
    assert.equal(exit?.source, body + newline.repeat(2));
    const prose = parseDocument(exit.source, "org").fields.find(item => item.from === exit.caret);
    assert.equal(prose?.kind, "prose");
    assert.equal(prose.text, "");
  }
});

test("Org continues a nested checkbox at its own indentation", () => {
  const source = "- Parent\n  - [X] Done\n\nFollowing.";
  const snapshot = parseDocument(source, "org");
  const field = snapshot.fields.find(item => item.text === "Done");
  const plan = planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length });
  assert.equal(plan?.source, source.replace("Done", "Done\n  - [ ] "));
});
