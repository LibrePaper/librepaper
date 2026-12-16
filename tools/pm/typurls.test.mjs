import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { scanTypstBareUrls, scanTypstCitations } from "../../web/src/lib/prosemirror/typst-inline-objects.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const fixtures = JSON.parse(readFileSync(fileURLToPath(new URL("../../tools/syntax-inventory/edits/fixtures.json", import.meta.url)), "utf8"));
const fixture = id => {
  const result = fixtures.find(item => item.id === id);
  assert.ok(result, `fixture ${id} exists`);
  return result;
};

test("bare Typst URLs become exact source atoms with punctuation left beside them", () => {
  const source = fixture("typst.link.bare-url").source;
  const url = "https://typst.app/docs";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const urls = [];
  doc.descendants(node => { if (node.type.name === "raw_inline" && node.attrs.value.startsWith("https://")) urls.push(node); });
  assert.equal(urls.length, 1);
  assert.equal(urls[0].attrs.value, url);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.deepEqual(scanTypstBareUrls("Go https://typst.app/docs. Next"), [
    { from: 3, to: 25, value: url },
  ]);
});

test("Typst citation locators stay attached to the citation through key edits", () => {
  const source = fixture("typst.cite.locator-bracket").source;
  const doc = parse(source, "typst");
  let citation = null;
  doc.content.forEach(block => block.content?.forEach(node => {
    if (node.type === "citation") citation = node;
  }));
  assert.ok(citation);
  assert.equal(citation.attrs.value, "smith2020");
  assert.equal(citation.attrs.locator, "p. 7");
  assert.equal(citation.attrs.raw, "@smith2020[p. 7]");
  assert.equal(serialize(doc, "typst"), source);

  const changed = structuredClone(doc);
  const target = changed.content.flatMap(block => block.content || []).find(node => node.type === "citation");
  target.attrs.value = "smith2021";
  assert.equal(serialize(changed, "typst"), source.replace("@smith2020[p. 7]", "@smith2021[p. 7]"));
  assert.deepEqual(scanTypstCitations("See @smith2020[p. 7] now."), [
    { from: 4, to: 20, value: "@smith2020[p. 7]", key: "smith2020", locator: "p. 7" },
  ]);
});
