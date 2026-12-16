import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const findNodes = (doc, type) => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === type) found.push({ node, pos }); });
  return found;
};

test("braced citation keys are atoms and retain their braced spelling when edited", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = "Before.\n\nThe braced form @{smith2020a} is cited.\n\nAfter.\n";
    const doc = parse(source, format);
    const citation = findNodes(schema.nodeFromJSON(doc), "citation")[0]?.node;
    assert.ok(citation);
    assert.equal(citation.attrs.value, "smith2020a");
    assert.equal(citation.attrs.raw, "@{smith2020a}");
    assert.equal(serialize(doc, format), source);
    const changed = structuredClone(doc);
    const editCitation = node => {
      if (node.type === "citation") node.attrs.value = "smith2021b";
      for (const child of node.content || []) editCitation(child);
    };
    editCitation(changed);
    assert.equal(serialize(changed, format), source.replace("@{smith2020a}", "@{smith2021b}"));
  }
});

test("narrative citation locators are editable while brackets stay hidden", () => {
  const source = "Before.\n\n@smith2020 [p. 33] reports the same figure.\n\nAfter.\n";
  for (const format of ["markdown", "quarto"]) {
    const doc = schema.nodeFromJSON(parse(source, format));
    const citations = findNodes(doc, "citation");
    assert.equal(citations.length, 1);
    assert.equal(citations[0].node.attrs.raw, "@smith2020");
    assert.equal(citations[0].node.attrs.narrative, true);
    const locator = findNodes(doc, "text").find(({ node }) => node.text === "p. 33")?.node;
    assert.ok(locator);
    assert.equal(locator.marks.some(mark => mark.type.name === "citation_locator"), true);
    assert.equal(serialize(doc.toJSON(), format), source);
  }
  const punctuated = schema.nodeFromJSON(parse("@smith2020. [p. 33] reports.", "markdown"));
  assert.equal(findNodes(punctuated, "citation").length, 0);
  assert.equal(findNodes(punctuated, "text").some(({ node }) => node.marks.some(mark => mark.type.name === "citation_locator")), false);
  assert.equal(serialize(punctuated.toJSON(), "markdown"), "@smith2020. [p. 33] reports.");
});

test("deleting a narrative citation reparses its detached locator as literal source text", () => {
  const source = "Before.\n\n@smith2020 [p. 33] reports the same figure.\n\nAfter.\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const citation = findNodes(doc, "citation")[0];
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.delete(citation.pos, citation.pos + citation.node.nodeSize);
  assert.equal(transactionChangesContextDefinition([transaction], "markdown"), true);
  const changedSource = serialize(transaction.doc.toJSON(), "markdown");
  assert.equal(changedSource, source.replace("@smith2020", ""));
  const reparsed = parse(changedSource, "markdown");
  assert.equal(serialize(reparsed, "markdown"), changedSource);
  assert.equal(findNodes(schema.nodeFromJSON(reparsed), "citation").length, 0);
});

test("citation detection does not consume email addresses, adjacent links, footnotes, nested brackets or bracketed citations", () => {
  const source = "Email ada@example.org. @smith2020 [read more](https://example.org) @lee2020 [^1] @kim2020 [see [appendix]] @pat2020 [@lee2021].";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert.equal(findNodes(doc, "citation").length, 0);
  assert.ok(findNodes(doc, "raw_inline").some(({ node }) => node.attrs.value === "@smith2020"));
  assert.ok(findNodes(doc, "text").some(({ node }) => node.text === "read more" && node.marks.some(mark => mark.type.name === "link")));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
});
