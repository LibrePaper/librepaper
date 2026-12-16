import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const markdown = "Before stays.\n\n> This is a block quote.\n> It has two lines.\n\nAfter stays.\n";

function edit(doc, source, format, needle, replacement) {
  let range;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const offset = node.text.indexOf(needle);
    if (offset >= 0) range = { from: pos + offset, to: pos + offset + needle.length };
  });
  assert(range, `missing editable quote text: ${needle}`);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format,
    map: createPositionMap(doc, source, format),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("Markdown blockquote hides markers, maps its prose, and preserves source around edits", () => {
  const doc = schema.nodeFromJSON(parse(markdown, "markdown"));
  assert.equal(serialize(doc.toJSON(), "markdown"), markdown);
  let quote;
  doc.descendants(node => { if (node.type.name === "blockquote") quote = node; });
  assert(quote);
  assert.equal(quote.childCount, 2);
  assert.equal(quote.textContent, "This is a block quote.It has two lines.");
  assert(!quote.textContent.includes(">"));

  const changed = edit(doc, markdown, "markdown", "quote", "quotation");
  assert.equal(changed, markdown.replace("block quote", "block quotation"));
  assert.equal(serialize(schema.nodeFromJSON(parse(changed, "markdown")).toJSON(), "markdown"), changed);
});

test("Quarto blockquote text remains editable with its metadata and surrounding blocks intact", () => {
  const source = `---\ntitle: Quoted example\nformat: html\n---\n\nBefore.\n\n> A quoted **claim** stays readable.\n> The next line remains quoted.\n\nAfter.\n`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  const changed = edit(doc, source, "quarto", "claim", "result");
  assert.equal(changed, source.replace("claim", "result"));
  assert.equal(serialize(schema.nodeFromJSON(parse(changed, "quarto")).toJSON(), "quarto"), changed);
});
