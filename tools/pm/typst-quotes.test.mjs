import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { replaceTypstContainerTitle } from "../../web/src/lib/prosemirror/frame-controls.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function containers(doc, environment) {
  const found = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "container" && node.attrs.environment === environment) found.push({ node, pos });
  });
  return found;
}

test("Typst block quote attribution labels remain structured and safely editable", () => {
  const source = "Before stays.\n\n#set quote(block: true)\n#quote(attribution: <smith2020>)[\n  Plain statements of method help readers reproduce results.\n]\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const [{ node }] = containers(doc, "quote");
  assert.equal(node.attrs.titleMode, "typst-quote-label");
  assert.equal(node.attrs.title, "smith2020");
  assert.equal(node.textContent.trim(), "Plain statements of method help readers reproduce results.");
  const updated = replaceTypstContainerTitle(node.attrs.raw, node.attrs, "smith2021");
  assert.ok(updated);
  assert.equal(updated.raw, node.attrs.raw.replace("smith2020", "smith2021"));
  assert.equal(replaceTypstContainerTitle(node.attrs.raw, node.attrs, "not a label"), null);
});

test("Typst quote options preserve an editable block quote and inline unquoted content", () => {
  const source = "Before stays.\n\n#quote(quotes: true, block: true)[Block quote with marks.]\n#quote(quotes: false)[Inline quote without marks.]\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(containers(doc, "quote").length, 1);
  let quoteMark = false;
  doc.descendants(node => {
    if (node.isText && node.text === "Inline quote without marks.") {
      quoteMark = node.marks.some(mark => mark.type.name === "typst_quote");
    }
  });
  assert.equal(quoteMark, true);
});

test("Typst set quote rule enables an editable quote body without repeated block arguments", () => {
  const source = "#set quote(block: true)\n#quote(attribution: [Plato])[\n  Everything that is visible is a shadow of something else.\n]\n\nBefore stays.\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const [{ node }] = containers(doc, "quote");
  assert.equal(node.attrs.titleMode, "typst-quote-attribution");
  assert.equal(node.attrs.title, "Plato");
  assert.equal(node.textContent.trim(), "Everything that is visible is a shadow of something else.");
});

test("Typst block quote mode applies in order to calls without attribution", () => {
  const source = "Before stays.\n\n#set quote(block: true)\n#quote[\n  This body stays editable.\n]\n\nAfter stays.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const [{ node }] = containers(doc, "quote");
  assert.equal(node.textContent.trim(), "This body stays editable.");
});
