import assert from "node:assert/strict";
import test from "node:test";
import { parseMarkdown, serializeMarkdown } from "../../web/src/lib/prosemirror/markdown.js";

const source = "Before ~~deleted~~, E = mc^2^, H~2~O, ` x_y `, [small caps]{.smallcaps}, [underlined]{.underline}, and [crossed]{.strikeout}.\n\nAfter stays.\n";

function allText(doc) {
  const found = [];
  const visit = node => {
    if (node.type === "text") found.push(node);
    for (const child of node.content || []) visit(child);
  };
  visit(doc);
  return found;
}

test("Pandoc inline styles preserve exact delimiters and source on round trip", () => {
  for (const format of ["markdown", "quarto"]) {
    const doc = parseMarkdown(source, format);
    assert.equal(serializeMarkdown(doc, format), source);
    const text = allText(doc);
    for (const type of ["strike", "superscript", "subscript", "smallcaps", "underline"]) {
      assert(text.some(item => item.marks?.some(mark => mark.type === type)), `${format} parses ${type}`);
    }
    const strike = text.find(item => item.text === "deleted");
    assert.equal(strike.marks.at(-1).attrs.sourceOpen, "~~");
    assert.equal(strike.marks.at(-1).attrs.sourceClose, "~~");
    assert(doc.content[0].content.some(item => item.type === "raw_inline" && item.attrs.value === "` x_y `"));
  }
});

test("editing styled content preserves surrounding source and span attributes", () => {
  for (const format of ["markdown", "quarto"]) {
    const doc = parseMarkdown(source, format);
    const strike = allText(doc).find(item => item.text === "deleted");
    strike.text = "removed";
    const output = serializeMarkdown(doc, format);
    assert.equal(output, source.replace("deleted", "removed"));
    assert(output.includes("[small caps]{.smallcaps}"));
    assert(output.includes("[underlined]{.underline}"));
    assert(output.includes("[crossed]{.strikeout}"));
  }
});

test("inline code runs with embedded backticks stay opaque and preserve their fence", () => {
  const raw = "Before ``a ` tick`` after.\n";
  const doc = parseMarkdown(raw, "markdown");
  assert.equal(serializeMarkdown(doc, "markdown"), raw);
  assert(doc.content[0].content.some(item => item.type === "raw_inline" && item.attrs.value === "``a ` tick``"));
});
