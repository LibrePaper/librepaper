import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
const replaceField = (source, text, replacement, format = "markdown") => {
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(item => item.text === text && item.extents.some(extent => extent.link));
  assert.ok(field, `label field ${text}`);
  return planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: text.length, text: replacement })?.source ?? null;
};

test("links guard: label edits keep the link", () => {
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", "Home"), "See [Home](https://x.y) now.");
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", "a[b"), "See [a\\[b](https://x.y) now.");
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", "a]b"), "See [a\\]b](https://x.y) now.");
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", "a\\"), "See [a\\\\](https://x.y) now.");
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", "`"), "See [\\`](https://x.y) now.");
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", "*"), "See [\\*](https://x.y) now.");
});

test("links guard: refuse an empty label", () => {
  assert.equal(replaceField("See [the site](https://x.y) now.", "the site", ""), null);
  assert.equal(replaceField("See [ab](u) now.", "ab", ""), null);
  assert.equal(replaceField("See [ab](u) now.", "ab", "b"), "See [b](u) now.");
});

test("links guard: wholly selected strong field cannot empty the label", () => {
  const source = "Read [**bold**](https://x.y) now.";
  assert.equal(replaceField(source, "bold", ""), null);
  const snapshot = parseDocument(source, "markdown");
  const field = snapshot.fields.find(item => item.text === "bold" && item.extents.some(extent => extent.link));
  const plan = planEdit(snapshot, { kind: "mark", id: field.id, from: 0, to: 4, mark: "strong" });
  assert.equal(plan.source, "Read [bold](https://x.y) now.");
});

test("links guard: emphasis marks inside a label keep the link", () => {
  const source = "Read [the site](https://x.y) now.";
  const snapshot = parseDocument(source, "markdown");
  const field = snapshot.fields.find(item => item.text === "the site" && item.extents.some(extent => extent.link));
  const plan = planEdit(snapshot, { kind: "mark", id: field.id, from: 4, to: 8, mark: "em" });
  assert.equal(plan.source, "Read [the *site*](https://x.y) now.");
});

test("links guard: multi-field labels", () => {
  const source = "Read [a *b* c](u) now.";
  assert.equal(replaceField(source, " c", " d"), "Read [a *b* d](u) now.");
  assert.equal(replaceField(source, "b", "B"), "Read [a *B* c](u) now.");
});

test("links guard: real fixtures", () => {
  assert.equal(replaceField("See [the Pandoc site](https://pandoc.org \"Pandoc home page\").", "the Pandoc site", "Home"),
    "See [Home](https://pandoc.org \"Pandoc home page\").");
  assert.equal(replaceField("See [the site](https://pandoc.org){.external target=\"_blank\"}.", "the site", "Site"),
    "See [Site](https://pandoc.org){.external target=\"_blank\"}.");
  assert.equal(replaceField("Read [**bold** and *italic* text](https://pandoc.org) in context.", "italic", "x"),
    "Read [**bold** and *x* text](https://pandoc.org) in context.");
});

test("links guard: headings, list items and table cells", () => {
  assert.equal(replaceField("# See [site](u)\n", "site", "home"), "# See [home](u)\n");
  assert.equal(replaceField("- Read [site](u) now\n", "site", "home"), "- Read [home](u) now\n");
  assert.equal(replaceField("| [site](u) | x |\n| --- | --- |\n| y | z |\n", "site", "home"),
    "| [home](u) | x |\n| --- | --- |\n| y | z |\n");
});

test("links guard: CRLF and consecutive edits", () => {
  let source = "Intro\r\n\r\nSee [site](u) now.\r\n";
  for (const [before, after] of [["site", "home"], ["home", "homepage"], ["homepage", "h"]]) {
    source = replaceField(source, before, after);
    assert.equal(source, `Intro\r\n\r\nSee [${after}](u) now.\r\n`);
  }
});
