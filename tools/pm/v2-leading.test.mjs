import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

// A hidden comment at the start is not a paragraph, but blank lines after it should count
// exactly as they do after an ordinary line (see v2-gaps.test.mjs). Only blank lines before
// any content (the very start of the document) make an empty first paragraph.
const gaps = [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2]];
// A comment-only file always offers one insertion point.
const ends = [[0, 1], [1, 1], [2, 1], [3, 2]];
const hidden = { latex: "% note", typst: "// note", markdown: "<!-- note -->", quarto: "<!-- note -->" };
const multi = { latex: "% note\n% more", typst: "/* note\nmore */", markdown: "<!--\nnote\n-->", quarto: "<!--\nnote\n-->" };
const protectedBlock = { latex: "\\[x^2\\]", typst: "$ x^2 $", markdown: "$$x^2$$", quarto: "$$x^2$$" };

const empties = snapshot => snapshot.blocks.filter(block => block.kind === "prose" && block.inline.every(item => item.kind !== "opaque" && !item.text.trim()));
const fieldOf = (snapshot, text) => snapshot.fields.find(field => field.text === text);
const native = (text, newline) => text.replaceAll("\n", newline);
// Comment bytes never reach an editable field.
const hides = snapshot => assert.equal(snapshot.fields.some(field => String(field.text ?? "").includes("note")), false);

for (const format of ["latex", "typst", "markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
  const name = `${format} ${newline.length}`;
  const comment = native(hidden[format], newline);

  test(`${name}: an initial comment counts as one ordinary line before blank lines`, () => {
    for (const [count, expected] of gaps) {
      const snapshot = parseDocument(comment + newline.repeat(count) + "After.", format);
      assert.equal(empties(snapshot).length, expected, String(count));
      assert.ok(fieldOf(snapshot, "After."));
      hides(snapshot);
    }
    for (const [count, expected] of ends) assert.equal(empties(parseDocument(comment + newline.repeat(count), format)).length, expected, `end ${count}`);
  });

  test(`${name}: two comments, a multi-line comment and a spaced comment`, () => {
    const prefixes = [comment + newline + comment, native(multi[format], newline), "  " + comment + "  "];
    for (const prefix of prefixes) for (const [count, expected] of gaps) {
      const snapshot = parseDocument(prefix + newline.repeat(count) + "After.", format);
      assert.equal(empties(snapshot).length, expected, `${JSON.stringify(prefix)} ${count}`);
      assert.ok(fieldOf(snapshot, "After."));
      hides(snapshot);
    }
  });

  test(`${name}: an indented comment between paragraphs and after a protected block counts like an unindented one`, () => {
    const indented = "  " + comment + "  ";
    for (const [count, expected] of gaps) {
      const between = (line) => parseDocument("Before." + newline + line + newline.repeat(count) + "After.", format);
      assert.equal(empties(between(indented)).length, expected, `between ${count}`);
      assert.equal(empties(between(comment)).length, expected, `unindented between ${count}`);
      assert.ok(fieldOf(between(indented), "After."));
      hides(between(indented));
      const after = (line) => parseDocument(native(protectedBlock[format], newline) + newline + line + newline.repeat(count) + "After.", format);
      assert.equal(empties(after(indented)).length, expected, `after block ${count}`);
      assert.equal(empties(after(comment)).length, expected, `unindented after block ${count}`);
      assert.ok(fieldOf(after(indented), "After."));
      hides(after(indented));
    }
  });

  test(`${name}: a hidden-only document keeps its trailing editable line`, () => {
    const snapshot = parseDocument(comment + newline.repeat(2), format);
    assert.equal(snapshot.blocks.length, 1);
    assert.equal(snapshot.blocks[0].from, snapshot.source.length);
    assert.equal(empties(snapshot).length, 1);
    hides(snapshot);
  });

  test(`${name}: a protected block after an initial comment keeps its own range`, () => {
    const object = native(protectedBlock[format], newline), head = comment + newline.repeat(2);
    const snapshot = parseDocument(head + object + newline.repeat(2) + "After.", format);
    assert.equal(empties(snapshot).length, 0);
    const block = snapshot.blocks.find(item => item.from === head.length);
    assert.equal(block?.kind, "opaque");
    assert.equal(snapshot.source.slice(block.from, block.to), object);
    assert.ok(fieldOf(snapshot, "After."));
    hides(snapshot);
  });

  test(`${name}: blank lines at the very start keep today's empty paragraphs`, () => {
    for (const [text, expected] of [["\nText.", 1], ["\n\nText.", 1], ["\n\n\nText.", 2], ["  \n\nText.", 1]]) {
      assert.equal(empties(parseDocument(native(text, newline), format)).length, expected, JSON.stringify(text));
    }
  });

  if (format === "markdown" || format === "quarto") test(`${name}: front matter, blank line, comment, blank line`, () => {
    const front = native("---\ntoc: true\n---", newline);
    const snapshot = parseDocument(front + newline.repeat(2) + comment + newline.repeat(2) + "After.", format);
    assert.equal(empties(snapshot).length, 0);
    assert.equal(snapshot.blocks[0].kind, "opaque");
    assert.equal(snapshot.source.slice(snapshot.blocks[0].from, snapshot.blocks[0].to), front);
    assert.ok(fieldOf(snapshot, "After."));
    hides(snapshot);
  });

  if (format === "typst") test(`${name}: #set and #show rules after an initial comment`, () => {
    for (const lead of [comment, native("/* note */", newline)]) for (const rule of ["#set text(red)", "#show heading: set text(blue)"]) {
      const snapshot = parseDocument(lead + newline.repeat(2) + rule + newline.repeat(2) + "After.", format);
      assert.equal(empties(snapshot).length, 0, `${lead} ${rule}`);
      assert.ok(fieldOf(snapshot, "After."));
      hides(snapshot);
    }
  });

  if (format === "latex") test(`${name}: LaTeX comments before the preamble, in it and after begin{document}`, () => {
    const cases = [
      comment + newline.repeat(2) + "\\documentclass{article}" + newline + "\\begin{document}" + newline + "Text." + newline + "\\end{document}",
      "\\documentclass{article}" + newline + comment + newline.repeat(2) + "\\usepackage{x}" + newline + "\\begin{document}" + newline + "Text." + newline + "\\end{document}",
      "\\documentclass{article}" + newline + "\\begin{document}" + newline + comment + newline.repeat(2) + "Text." + newline + "\\end{document}",
    ];
    for (const source of cases) {
      const snapshot = parseDocument(source, format);
      assert.equal(empties(snapshot).length, 0, JSON.stringify(source));
      assert.ok(fieldOf(snapshot, "Text."));
      hides(snapshot);
    }
  });
}

// Typing into the first visible paragraph after a hidden comment leaves the comment bytes alone.
for (const [format, newline] of [["markdown", "\n"], ["latex", "\n"], ["typst", "\r\n"]]) {
  test(`${format} ${newline.length}: typing before the first paragraph after an initial comment`, () => {
    const comment = native(hidden[format], newline), source = comment + newline.repeat(2) + "Text.";
    const snapshot = parseDocument(source, format);
    const edit = planEdit(snapshot, { kind: "replace", id: fieldOf(snapshot, "Text.").id, from: 0, to: 0, text: "Lead " });
    assert.equal(edit?.source, comment + newline.repeat(2) + "Lead Text.");
    assert.equal(empties(parseDocument(edit.source, format)).length, 0);
  });
}
