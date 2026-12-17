import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const doc = source => schema.nodeFromJSON(parse(source, "quarto"));

function edit(docNode, needle, replacement) {
  let from;
  docNode.descendants((node, position) => {
    if (node.isText && from === undefined) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) from = position + offset;
    }
  });
  assert.notEqual(from, undefined, `text not found: ${needle}`);
  const tr = new Transform(docNode);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, docNode.resolve(from + 1).marks()));
  return tr.doc;
}

function editMath(docNode, oldValue, value) {
  let position;
  docNode.descendants((node, pos) => {
    if (node.type.name === "math_display" && node.attrs.value === oldValue) position = pos;
  });
  assert.notEqual(position, undefined, `display equation not found: ${oldValue}`);
  const node = docNode.nodeAt(position);
  const tr = new Transform(docNode);
  tr.setNodeMarkup(position, undefined, { ...node.attrs, value });
  return tr.doc;
}

test("Quarto cross-reference labels stay hidden and native while headings and math are edited", () => {
  const source = "# Introduction {#sec-intro}\n\n$$\ny = x + 1\n$$ {#eq-model}\n";
  const original = doc(source);
  const labels = [];
  original.descendants(node => {
    if (node.type.name === "heading") labels.push(node.attrs.optional);
    if (node.type.name === "math_display") labels.push(node.attrs.label);
  });
  assert.deepEqual(labels, [" {#sec-intro}", "eq-model"]);
  assert.equal(serialize(original.toJSON(), "quarto"), source);
  const changed = editMath(edit(original, "Introduction", "Background"), "y = x + 1", "y = x + 2");
  const output = serialize(changed.toJSON(), "quarto");
  assert.equal(output, source.replace("Introduction", "Background").replace("x + 1", "x + 2"));
  assert.equal(serialize(doc(output).toJSON(), "quarto"), output);
});

test("Quarto Markdown figures retain cross-reference attributes during caption edits", () => {
  const source = "![Trend over time.](plot.png){#fig-plot}\n";
  const original = doc(source);
  let figure;
  original.descendants(node => { if (node.type.name === "figure") figure = node; });
  assert.equal(figure.attrs.label, "fig-plot");
  const changed = edit(original, "Trend over time.", "Annual trend.");
  assert.equal(serialize(changed.toJSON(), "quarto"), "![Annual trend.](plot.png){#fig-plot}\n");
});

test("known conditional and theorem div bodies are editable with exact wrapper syntax", () => {
  for (const [opening, id] of [
    ['::: {.content-hidden when-format="pdf"}', "conditional"],
    [":::: {#thm-pythagorean}", "theorem"],
  ]) {
    const source = `${opening}\nA useful statement.\n${opening.startsWith("::::") ? "::::" : ":::"}\n`;
    const original = doc(source);
    let container;
    original.descendants(node => { if (node.type.name === "container") container = node; });
    assert(container, `${id} div should have a visual container`);
    assert.equal(serialize(original.toJSON(), "quarto"), source);
    const changed = edit(original, "useful", "important");
    assert.equal(serialize(changed.toJSON(), "quarto"), source.replace("useful", "important"));
  }
});

test("proof div prose stays editable while its native wrapper remains exact", () => {
  const source = "::: {.proof}\nImmediate from the definition.\n:::\n";
  const original = doc(source);
  let proof;
  original.descendants(node => { if (node.type.name === "container" && node.attrs.environment === "quarto-proof") proof = node; });
  assert.ok(proof, "the proof class is represented by a semantic container");
  assert.equal(serialize(original.toJSON(), "quarto"), source);
  const changed = edit(original, "definition", "argument");
  assert.equal(serialize(changed.toJSON(), "quarto"), source.replace("definition", "argument"));
});

test("Quarto subtable divs retain semantic tables and edit cells and prose exactly", () => {
  const source = "Before stays.\n\n::: {#tbl-panel layout-ncol=2}\n\n::: {#tbl-first}\n\n| Col A |\n| ----- |\n| 1     |\n\nFirst table.\n:::\n\n::: {#tbl-second}\n\n| Col B |\n| ----- |\n| 2     |\n\nSecond table.\n:::\n\nCombined tables.\n:::\n\nSee @tbl-panel, including @tbl-first.\n\nAfter stays.\n";
  const original = doc(source);
  const containers = [], tables = [];
  original.descendants(node => {
    if (node.type.name === "container" && ["tbl-panel", "tbl-first", "tbl-second"].includes(node.attrs.label)) containers.push(node);
    if (node.type.name === "table") tables.push(node);
  });
  assert.equal(containers.length, 3, "outer table group and both labeled subtables are containers");
  assert.equal(tables.length, 2, "both inner grids remain semantic tables with editable cells");
  const panel = containers.find(node => node.attrs.label === "tbl-panel");
  assert.equal(panel.attrs.layoutNcol, 2, "the column layout remains available to the visual container");
  assert.equal(serialize(original.toJSON(), "quarto"), source);
  const changed = edit(edit(edit(original, "Col A", "Group"), "1", "10"), "Second table", "Second result");
  assert.equal(serialize(changed.toJSON(), "quarto"), source.replace("Col A", "Group").replace("| 1     |", "| 10     |").replace("Second table", "Second result"));
});

test("unknown Quarto divs remain native opaque source", () => {
  const source = "::: {.custom-widget data-mode=fast}\n\nKeep this intact.\n\n:::\n";
  const original = doc(source);
  let raw = false;
  original.descendants(node => { raw ||= node.type.name === "raw_block"; });
  assert(raw);
  assert.equal(serialize(original.toJSON(), "quarto"), source);
  // An empty conditional div is a container instead; see quarto-empty-div.test.mjs.
  const empty = doc('::: {.panel-tabset}\n\n:::\n');
  let emptyRaw = false;
  empty.descendants(node => { emptyRaw ||= node.type.name === "raw_block"; });
  assert(emptyRaw);
});

test("position map owns Quarto heading text without the cross-reference suffix", () => {
  const source = "## Methods ## {#sec-methods}\n";
  const original = doc(source);
  let textPos;
  original.descendants((node, pos) => { if (node.isText) textPos = pos; });
  const map = createPositionMap(original, source, "quarto");
  assert.equal(map.toSource(textPos), source.indexOf("Methods"));
  assert.equal(map.toVisual(source.indexOf("Methods")), textPos);
  assert.equal(map.toVisual(source.indexOf("{#sec-methods}"), -1), textPos + "Methods".length);
});

test("position map maps editable Quarto conditional body text", () => {
  const source = '::: {.content-visible when-format="html"}\n\nShown body.\n\n:::\n';
  const original = doc(source);
  let textPos;
  original.descendants((node, pos) => { if (node.isText && node.text.includes("Shown")) textPos = pos; });
  assert.notEqual(textPos, undefined);
  const map = createPositionMap(original, source, "quarto");
  assert.equal(map.toSource(textPos), source.indexOf("Shown"));
  assert.equal(map.toVisual(source.indexOf("Shown")), textPos);
});
