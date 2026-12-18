import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { decodeMarkdownInline, markdownTextSourceOffsets } from "../../web/src/lib/prosemirror-shared/native.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function replace(source, needle, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let target = null;
  doc.descendants((node, pos) => {
    if (!target && node.isText) {
      const index = node.text.indexOf(needle);
      if (index >= 0) target = { from: pos + index, to: pos + index + needle.length };
    }
  });
  assert(target, `missing displayed text ${needle}`);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, target.from, target.to);
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "markdown",
    map: createPositionMap(doc, source, "markdown"),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined, "visible inline text has a safe native mapping");
  return result.source;
}

function textPosition(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isText) {
      const index = node.text.indexOf(needle);
      if (index >= 0) found = pos + index;
    }
  });
  assert(Number.isInteger(found), `missing source text ${needle}`);
  return found;
}

test("Markdown escaped punctuation and entities render as editable prose", () => {
  const source = "Use \\$5 for the bill and \\$10 for the tip.\n\nEscape symbols such as \\& \\% \\{ \\} \\[ \\] \\| and \\@ in text.\n\nCopyright &copy; 2026 &mdash; all rights &amp; wrongs reserved.\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const visible = [];
  const atoms = [];
  doc.descendants(node => {
    if (node.isText) visible.push(node.text);
    else if (node.isInline) atoms.push(node.type.name);
  });
  assert.equal(serialize(doc.toJSON(), "markdown"), source, "unchanged native spellings round trip exactly");
  assert.ok(visible.join("").includes("Use $5 for the bill and $10 for the tip."));
  assert.ok(visible.join("").includes("Escape symbols such as & % { } [ ] | and @ in text."));
  assert.ok(visible.join("").includes("Copyright © 2026 — all rights & wrongs reserved."));
  assert.deepEqual(atoms, [], "escaped dollar signs stay text instead of math atoms");

  assert.equal(replace(source, "$5", "five dollars"),
    source.replace("\\$5", "five dollars"), "editing escaped dollar text preserves other source escapes");
  assert.equal(replace(source, "@", "at"),
    source.replace("\\@", "at"), "editing one escaped punctuation glyph preserves its neighbors");
  assert.equal(replace(source, "©", "(c)"),
    source.replace("&copy;", "(c)"), "editing an entity glyph replaces only that entity's bytes");
  assert.equal(replace(source, "Copyright", "Rights"),
    source.replace("Copyright", "Rights"), "editing before an entity retains its exact reference spelling");
  const insertedEntity = replace(source, "tip.", "tip. &copy;");
  assert.equal(insertedEntity, source.replace("tip.", "tip. &copy;"));
  assert.equal(replace(insertedEntity, "©", "©!"), insertedEntity.replace("&copy;", "&copy;!"),
    "typing an entity-like sequence does not prevent a later edit through its displayed glyph");
});

test("Markdown inline source offsets cover escapes, entities and Unicode boundaries", () => {
  const source = String.raw`\$5 &copy; \&copy; &#x1F642;`;
  const visible = decodeMarkdownInline(source);
  assert.equal(visible, "$5 © &copy; 🙂");
  assert.equal(decodeMarkdownInline("&#10; &#x2028;"), "&#10; &#x2028;", "control and line separators stay literal source text");
  assert.equal(decodeMarkdownInline("&#00000000; &#x0000000;"), "&#00000000; &#x0000000;",
    "numeric references longer than Markdown's digit limits remain literal");
  const mapped = markdownTextSourceOffsets(source, visible, 0, false, true);
  assert(mapped);
  assert.equal(source.slice(0, mapped.end), String.raw`\$5 &copy; \&copy; &#x1F642;`);
  assert.equal(mapped.offsets[visible.indexOf("©") + 1] - mapped.offsets[visible.indexOf("©")], "&copy;".length);
  const smile = visible.indexOf("🙂");
  assert.equal(mapped.offsets[smile + 1], null, "the interior surrogate boundary has no source location");
});

test("Markdown entity spelling changes trigger local projection reconciliation", () => {
  const complete = source => {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    const state = EditorState.create({ schema, doc });
    const at = textPosition(doc, "&copy") + "&copy".length;
    const transaction = state.tr.insertText(";", at);
    assert.equal(transactionChangesContextDefinition([transaction], "markdown"), true,
      "a completed entity is reparsed before the next edit");
  };
  const insertBeforeSemicolon = source => {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    const state = EditorState.create({ schema, doc });
    const at = textPosition(doc, "&cop;") + "&cop".length;
    const transaction = state.tr.insertText("y", at);
    assert.equal(transactionChangesContextDefinition([transaction], "markdown"), true,
      "inserting before an existing semicolon completes an entity");
  };
  const deleteToEntity = source => {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    const state = EditorState.create({ schema, doc });
    const at = textPosition(doc, "&copxy;") + "&cop".length;
    const transaction = state.tr.delete(at, at + 1);
    assert.equal(transactionChangesContextDefinition([transaction], "markdown"), true,
      "deleting a character can complete an entity");
  };
  complete("Literal &copy\n");
  insertBeforeSemicolon("Literal &cop;\n");
  deleteToEntity("Literal &copxy;\n");
  const sourceAfterEntityCompletion = "Paragraph &copy; and \\$5.\n\nLiteral: &copy;\n\nLater block.\n";
  assert.equal(replace(sourceAfterEntityCompletion, "Later block.", "Later block.!"),
    sourceAfterEntityCompletion.replace("Later block.", "Later block.!"),
    "a block edit after entity projection retains exact source spelling");
  assert.equal(transactionChangesContextDefinition([
    EditorState.create({schema, doc: schema.nodeFromJSON(parse("Plain prose.\n", "markdown"))}).tr.insertText("!", 2),
  ], "markdown"), false, "unrelated prose edits avoid context reconciliation");
});
