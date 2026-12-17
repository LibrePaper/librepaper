import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";
for (const source of [String.raw`\begingroup\bfseries\itshape Bold and italic inside.\endgroup
Back to normal text.`, String.raw`{\raggedright Left aligned text.\par}`]) {
  test(`native declaration group: ${source}`, () => {
    const doc = parse(source, "latex");
    assert.equal(serialize(doc, "latex"), source);
    const text = doc.content[0].content.find(node => node.type === "text");
    assert.ok(text);
    const original = text.text;
    text.text += " changed";
    assert.equal(serialize(doc, "latex"), source.replace(original, original + " changed"));
    if (source.startsWith("\\begingroup")) assert.deepEqual(text.marks.map(mark => mark.type), ["latex_declaration_group"]);
  });
}

import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const original of [String.raw`\begingroup\bfseries\itshape Bold and italic inside.\endgroup
Back to normal text.`, String.raw`{\raggedright Left aligned text.\par}`]) {
  test(`planned word edits retain delimiters: ${original}`, () => {
    let source = original;
    let state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(source, "latex")) });
    const projected = () => {
      const json = parse(source, "latex");
      exposeBlankParagraphs(json, state.doc);
      return schema.nodeFromJSON(json);
    };
    const commit = (tr, expected) => {
      const after = state.apply(tr);
      const result = planTransaction({ before: state, after, source, format: "latex", map: createPositionMap(projected(), source, "latex"), transactions: [tr] });
      assert.equal(result.reason, undefined);
      assert.equal(result.source, expected);
      source = result.source;
      state = after;
      const fresh = projected();
      if (transactionChangesContextDefinition([tr], "latex")) {
        state = state.apply(applyProjectionUpdate(state.tr, fresh));
      }
      assert.equal(serialize(fresh.toJSON(), "latex"), source);
      assert.equal(state.doc.textContent, fresh.textContent);
      assert.equal(state.doc.content.size, fresh.content.size);
    };
    const word = original.includes("Bold") ? "Bold" : "Left";
    commit(state.tr.insertText("New", 1, 1 + word.length), source.replace(word, "New"));
    commit(state.tr.delete(1, 4), source.replace("New", ""));
    commit(state.tr.insertText("Again", 1), source.replace(original.includes("Bold") ? " and italic" : " aligned", original.includes("Bold") ? "Again and italic" : "Again aligned"));
    const styled = original.includes("Bold") ? "Again and italic inside." : "Again aligned text.";
    const opening = original.includes("Bold") ? String.raw`\begingroup\bfseries\itshape ` : String.raw`{\raggedright `;
    const closing = original.includes("Bold") ? String.raw`\endgroup` : String.raw`\par}`;
    commit(state.tr.delete(1, 1 + styled.length), source.replace(opening + styled + closing, ""));
    const typingMarks = state.storedMarks ?? state.selection.$from.marks();
    const wrapper = typingMarks.find(mark => mark.type.name === "latex_declaration_group");
    const replacement = wrapper ? wrapper.attrs.sourceOpen + "Restored" + wrapper.attrs.sourceClose : "Restored";
    // After projection the opening newline is hidden. Position 1 belongs to the following text.
    commit(state.tr.insertText("Restored", 1), source.replace(/^\n?/, prefix => prefix + replacement));
  });
}
