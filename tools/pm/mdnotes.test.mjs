import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const locate = (doc, predicate) => {
  let found = null;
  doc.descendants((node, pos) => { if (!found && predicate(node)) found = { node, pos }; });
  assert.ok(found, "expected footnote node was not parsed");
  return found;
};

for (const format of ["markdown", "quarto"]) {
  test(`${format} footnote reference source edit and deletion preserve neighboring bytes`, () => {
    const prefix = format === "quarto" ? "---\ntitle: Notes\n---\n\n" : "";
    const source = `${prefix}Before[^note-a] stays.\n\n[^note-a]: A short source note.\n\nAfter stays.\n`;
    const doc = schema.nodeFromJSON(parse(source, format));
    const reference = locate(doc, node => node.type.name === "literal" && node.attrs.raw === "[^note-a]");
    assert.equal(reference.node.attrs.value, "note-a");

    const state = EditorState.create({ schema, doc });
    const edit = state.tr.setNodeMarkup(reference.pos, undefined, { ...reference.node.attrs, raw: "[^note-b]", value: "note-b" });
    const edited = planTransaction({ before: state, after: state.apply(edit), source, format, map: createPositionMap(doc, source, format), transactions: [edit] });
    assert.equal(edited.source, source.replace("[^note-a]", "[^note-b]"));

    const editedDoc = schema.nodeFromJSON(parse(edited.source, format));
    const editedReference = locate(editedDoc, node => node.type.name === "literal" && node.attrs.raw === "[^note-b]");
    const deleteState = EditorState.create({ schema, doc: editedDoc });
    const remove = deleteState.tr.delete(editedReference.pos, editedReference.pos + editedReference.node.nodeSize);
    const deleted = planTransaction({ before: deleteState, after: deleteState.apply(remove), source: edited.source, format, map: createPositionMap(editedDoc, edited.source, format), transactions: [remove] });
    assert.equal(deleted.source, edited.source.replace("[^note-b]", ""));
  });

  test(`${format} footnote definition dialog edit retains editable prose and exact source`, () => {
    const prefix = format === "quarto" ? "---\ntitle: Notes\n---\n\n" : "";
    const source = `${prefix}Before stays.\n\n[^note-a]: A short source note.\n\nAfter stays.\n`;
    const doc = schema.nodeFromJSON(parse(source, format));
    const definition = locate(doc, node => node.type.name === "paragraph" && node.attrs.leading?.startsWith("[^note-a]:"));
    const state = EditorState.create({ schema, doc });
    const replacementSource = source.replace("A short source note.", "An updated source note.");
    const replacement = schema.nodeFromJSON(parse(replacementSource, format)).content.content.find(node => node.type.name === "paragraph" && node.attrs.leading?.startsWith("[^note-a]:"));
    assert.ok(replacement);
    const transaction = state.tr.replaceWith(definition.pos, definition.pos + definition.node.nodeSize, replacement);
    const result = planTransaction({ before: state, after: state.apply(transaction), source, format, map: createPositionMap(doc, source, format), transactions: [transaction] });
    assert.equal(result.source, replacementSource);
    assert.equal(replacement.textContent, "An updated source note.");

    const editedDoc = schema.nodeFromJSON(parse(result.source, format));
    const editedDefinition = locate(editedDoc, node => node.type.name === "paragraph" && node.attrs.leading?.startsWith("[^note-a]:"));
    const deleteState = EditorState.create({ schema, doc: editedDoc });
    const remove = deleteState.tr.delete(editedDefinition.pos, editedDefinition.pos + editedDefinition.node.nodeSize);
    const deleted = planTransaction({ before: deleteState, after: deleteState.apply(remove), source: result.source, format, map: createPositionMap(editedDoc, result.source, format), transactions: [remove] });
    assert.equal(deleted.source, `${prefix}Before stays.\n\nAfter stays.\n`);
  });
}
