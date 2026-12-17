import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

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
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "quarto")).toJSON(), "quarto"), result.source);
  return result.source;
}

test("Revealjs heading attributes stay hidden and exact during title edits", () => {
  const source = `## Cover slide {background-image="cover.jpg"}\n\nText over a photo.\n`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const heading = doc.child(0);
  assert.equal(heading.type.name, "heading");
  assert.equal(heading.attrs.optional, ' {background-image="cover.jpg"}');
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  const changed = editText(source, "Cover slide", "Opening slide");
  assert.equal(changed, source.replace("Cover slide", "Opening slide"));
  assert.equal(editText(changed, "Opening slide", "Cover slide"), source);
});

test("heading IDs, multiple classes, and width attributes stay hidden on title edits", () => {
  const source = "## Results {#results .custom .smaller width=50%}\n";
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const heading = doc.child(0);
  assert.equal(heading.textContent, "Results");
  assert.equal(heading.attrs.optional, " {#results .custom .smaller width=50%}");
  assert.equal(editText(source, "Results", "Findings"), "## Findings {#results .custom .smaller width=50%}\n");
});

test("Markdown heading class attributes remain source syntax around editable title text", () => {
  const source = "## A compact title {.smaller}\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  assert.equal(doc.child(0).attrs.optional, " {.smaller}");
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText) range = { from: pos, to: pos + node.text.length };
  });
  assert.ok(range);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("A shorter title", range.from, range.to);
  const plan = planTransaction({ before, after: before.apply(tr), source, format: "markdown",
    map: createPositionMap(doc, source, "markdown"), transactions: [tr] });
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, "## A shorter title {.smaller}\n");
});

test("Revealjs slide classes and auto-animate attributes remain separate from heading prose", () => {
  const source = `## Step one {auto-animate=true}\n\nSmall text.\n\n## Long slide {.scrollable}\n\nContent that exceeds one screen.\n\n## Dense slide {.smaller}\n\nMore text in a smaller font.\n`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const headings = [];
  doc.descendants(node => { if (node.type.name === "heading") headings.push(node); });
  assert.deepEqual(headings.map(node => node.attrs.optional), [" {auto-animate=true}", " {.scrollable}", " {.smaller}"]);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  const changed = editText(source, "Long slide", "Scrollable slide");
  assert.equal(changed, source.replace("Long slide", "Scrollable slide"));
});

test("Revealjs pause markers are source-owned block objects between editable prose", () => {
  const source = `First part shown.\n\n. . .\n\nSecond part appears after a click.\n`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const objects = [];
  doc.descendants(node => { if (node.type.name === "raw_block") objects.push(node); });
  assert.equal(objects.length, 1);
  assert.equal(objects[0].attrs.value.trim(), ". . .");
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.equal(editText(source, "First part shown.", "First section shown."), source.replace("First part shown.", "First section shown."));
});

test("fragment-index and incremental div bodies remain editable with their fence attributes intact", () => {
  const fragments = `::: {.fragment fragment-index=2}\nSecond in order.\n:::\n\n::: {.fragment fragment-index=1}\nFirst in order.\n:::\n`;
  const fragmentDoc = schema.nodeFromJSON(parse(fragments, "quarto"));
  const divs = [];
  fragmentDoc.descendants(node => { if (node.type.name === "container") divs.push(node); });
  assert.equal(divs.length, 2);
  assert(divs.every(node => node.attrs.environment === "quarto-fragment"));
  assert.equal(serialize(fragmentDoc.toJSON(), "quarto"), fragments);
  assert.equal(editText(fragments, "Second in order.", "Second to appear."), fragments.replace("Second in order.", "Second to appear."));

  const incremental = `::: {.nonincremental}\n- Eat spaghetti\n- Drink coffee\n:::\n`;
  const listDoc = schema.nodeFromJSON(parse(incremental, "quarto"));
  let list;
  listDoc.descendants(node => { if (node.type.name === "bullet_list") list = node; });
  assert(list, "the div body uses editable list structure");
  assert.equal(list.childCount, 2);
  assert.equal(editText(incremental, "Drink coffee", "Brew coffee"), incremental.replace("Drink coffee", "Brew coffee"));
});

test("Revealjs fragment effects with compound classes expose prose and preserve every class", () => {
  const source = `::: {.fragment .fade-out}\nFade out.\n:::\n\n::: {.fragment .highlight-red}\nHighlight red.\n:::\n\n::: {.fragment .fade-up}\nSlide up while fading in.\n:::\n`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const fragments = [];
  doc.descendants(node => { if (node.type.name === "container") fragments.push(node); });
  assert.equal(fragments.length, 3);
  assert(fragments.every(node => node.attrs.environment === "quarto-fragment"));
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  const changed = editText(source, "Fade out.", "Fade away.");
  assert.equal(changed, source.replace("Fade out.", "Fade away."));
  assert(changed.includes("::: {.fragment .fade-out}"));
});

test("dashboard card heading keeps its .card attribute while prose is edited", () => {
  const source = `### Sales {.card}\n\n\`\`\`{python}\n#| title: "Totals"\nprint(total)\n\`\`\`\n`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(0).type.name, "heading");
  assert.equal(doc.child(0).attrs.optional, " {.card}");
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.equal(editText(source, "Sales", "Revenue"), source.replace("Sales", "Revenue"));
});
