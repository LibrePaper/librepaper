import assert from "node:assert/strict";
import { test } from "node:test";
import { rtfBlocks } from "../../src/lib/clipboard-rtf.js";

const run = (text, ...marks) => ({ text, marks });
const paragraph = (...runs) => ({ kind: "p", runs });

test("reads RTF paragraphs and scopes character styling to groups", () => {
  assert.deepEqual(rtfBlocks(String.raw`{\rtf1\ansi Plain {\b bold {\i both}}.\par H{\sub 2}O {\super 3}\par}`), [
    paragraph(run("Plain "), run("bold ", "strong"), run("both", "strong", "em"), run(".")),
    paragraph(run("H"), run("2", "subscript"), run("O "), run("3", "superscript")),
  ]);
});

test("reads escaped characters and consumes Unicode fallback bytes", () => {
  assert.deepEqual(rtfBlocks(String.raw`{\rtf1\ansi\ansicpg1252\uc1 caf\'e9 \u8212? \u-10179?\u-8704? \{\\\}}`), [
    paragraph(run("café — 😀 {\\}")),
  ]);
});

test("skips tables, binary data, fields and unknown optional destinations", () => {
  assert.deepEqual(rtfBlocks(String.raw`{\rtf1{\fonttbl{\f0 Times;}}A{\pict\bin3 }{\}{\field{\*\fldinst HYPERLINK}{\fldrslt Hidden}}{\*\private hidden}B}`), [
    paragraph(run("AB")),
  ]);
});

test("falls back for unsupported encodings and structurally invalid input", () => {
  assert.equal(rtfBlocks(String.raw`{\rtf1\ansi\ansicpg932 text}`), null);
  assert.equal(rtfBlocks(String.raw`{\rtf1 {truncated}`), null);
  assert.equal(rtfBlocks(String.raw`{\rtf1\bin100 x}`), null);
  assert.equal(rtfBlocks(String.raw`{\rtf1 text} extra`), null);
  assert.equal(rtfBlocks("plain text"), null);
});

test("suppresses hidden and deleted text and restores formatting at group boundaries", () => {
  assert.deepEqual(rtfBlocks(String.raw`{\rtf1 A{\v hidden{\v0 B}hidden\par}C{\deleted removed{\deleted0 D}}E}`), [
    paragraph(run("ABCDE")),
  ]);
});
