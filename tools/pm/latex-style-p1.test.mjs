import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { scanStyleInline, safeTextStyle, safeTextLang } from "../../web/src/lib/prosemirror/styles.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("grouped LaTeX font sizes retain their delimiters and map to safe style marks", () => {
  const source = String.raw`Before {\small footnote-sized text} and {\Large heading-sized text} after.`;
  const spans = scanStyleInline(source, "latex");
  assert.deepEqual(spans.map(({ type, args }) => [type, args]), [["text_style", "size:.9em"], ["text_style", "size:1.44em"]]);
  assert.equal(safeTextStyle(spans[0].args).fontSize, ".9em");
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const marked = [];
  doc.descendants(node => { if (node.isText && node.text.includes("footnote-sized")) marked.push(...node.marks); });
  assert.ok(marked.some(mark => mark.type.name === "text_style" && mark.attrs.args === "size:.9em"));
});

test("LaTeX foreignlanguage exposes only the literal body with a language mark", () => {
  const source = String.raw`The phrase \foreignlanguage{french}{bonjour tout le monde} is short.`;
  const [span] = scanStyleInline(source, "latex").filter(item => item.type === "text_style" && item.args === "lang:french");
  assert.ok(span);
  assert.equal(source.slice(span.contentFrom, span.contentTo), "bonjour tout le monde");
  assert.equal(safeTextLang(span.args), "french");
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("unknown language tags and multiline font wrappers stay native text", () => {
  assert.equal(scanStyleInline(String.raw`\foreignlanguage{not a language}{words}`, "latex").length, 0);
  assert.equal(scanStyleInline("{\\small wrapped\ntext}", "latex").length, 0);
});
