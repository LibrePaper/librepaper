import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function firstContainer(source) {
  const node = schema.nodeFromJSON(parse(source, "quarto")).child(0);
  assert.equal(node.type.name, "container", source);
  return node;
}

function titleOf(divOpening) {
  return firstContainer(`${divOpening}\nBody text.\n:::\n`).attrs.title;
}

function editText(source, fromText, toText) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(fromText);
    if (at >= 0) range = { from: pos + at, to: pos + at + fromText.length };
  });
  assert.ok(range, `editable text exists: ${fromText}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(toText, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "quarto",
    map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("card title is the decoded double-quoted title attribute", () => {
  assert.equal(titleOf(`::: {.card title="Q4 revenue"}`), "Q4 revenue");
});

test("card title is the decoded single-quoted title attribute", () => {
  assert.equal(titleOf(`::: {.card title='Revenue "net" total'}`), `Revenue "net" total`);
});

test("card title is a bare title attribute value", () => {
  assert.equal(titleOf(`::: {.card title=Totals}`), "Totals");
});

test("card title undoes escaped quotes and backslashes", () => {
  assert.equal(titleOf(String.raw`::: {.card title="A \"quoted\" title"}`), `A "quoted" title`);
  assert.equal(titleOf(String.raw`::: {.card title='It\'s here'}`), "It's here");
  assert.equal(titleOf(String.raw`::: {.card title="a\\b"}`), "a\\b");
});

test("card title is empty when the title attribute is absent or empty", () => {
  assert.equal(titleOf("::: {.card}"), "");
  assert.equal(titleOf("::: {.card #sales .bg-light}"), "");
  assert.equal(titleOf(`::: {.card title=""}`), "");
  assert.equal(titleOf(`::: {.card title=''}`), "");
});

test("card title is empty when the title attribute is repeated", () => {
  assert.equal(titleOf(`::: {.card title="A" title="B"}`), "");
});

test("card title keeps the environment name and the other attributes unchanged", () => {
  const card = firstContainer(`::: {#fig-sales .card title="Totals" width=50%}\nBody text.\n:::\n`);
  assert.equal(card.attrs.environment, "quarto-card");
  assert.equal(card.attrs.label, "fig-sales");
  assert.equal(card.attrs.title, "Totals");
});

test("other Quarto div kinds keep their existing title value", () => {
  assert.equal(titleOf("::: {.column-margin}"), "column-margin");
  assert.equal(titleOf("::: {.callout-note}"), "");
  assert.equal(titleOf("::: {#thm-pyth}"), "thm-pyth");
});

test("editing the card body leaves the title attribute byte-exact", () => {
  const source = `::: {.card title="Q4 revenue"}\nBody text here.\n:::\n`;
  const changed = editText(source, "Body text", "Revenue text");
  assert.equal(changed, source.replace("Body text", "Revenue text"));
  assert.equal(firstContainer(changed).attrs.title, "Q4 revenue");
  assert.ok(changed.startsWith(`::: {.card title="Q4 revenue"}\n`));
});

test("the title attribute is not used to serialize the card", () => {
  const source = `::: {.card title="Q4 revenue"}\nBody text here.\n:::\n`;
  const json = schema.nodeFromJSON(parse(source, "quarto")).toJSON();
  assert.equal(serialize(json, "quarto"), source);
  const retitled = structuredClone(json);
  retitled.content[0].attrs.title = "Different display text";
  assert.equal(serialize(retitled, "quarto"), source);
});

test("the seven interface catalogues each contain a non-empty pm_card message", () => {
  for (const locale of ["en", "fr", "es", "pt", "de", "ja", "zh"]) {
    const messages = JSON.parse(readFileSync(new URL(`../../web/messages/${locale}.json`, import.meta.url), "utf8"));
    assert.equal(typeof messages.pm_card, "string", locale);
    assert.notEqual(messages.pm_card.trim(), "", locale);
  }
});
