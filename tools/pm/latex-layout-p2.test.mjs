import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function containerFor(source, environment) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const container = doc.content.content.find(node => node.type.name === "container" && node.attrs.environment === `latex-layout-${environment}`);
  assert.ok(container, `${environment} is projected as an editable container`);
  assert.equal(serialize(doc.toJSON(), "latex"), source, `${environment} round trips exactly`);
  return { doc, container };
}

function edit(source, environment, target, replacement) {
  const { doc } = containerFor(source, environment);
  let from = null, to = null;
  doc.descendants((node, pos) => {
    if (from != null || !node.isText) return;
    const at = node.text.indexOf(target);
    if (at >= 0) { from = pos + at; to = from + target.length; }
  });
  assert.ok(Number.isInteger(from), `editable text exists: ${target}`);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, from, to);
  const plan = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format: "latex",
    map: createPositionMap(doc, source, "latex"),
    transactions: [transaction],
  });
  assert.equal(plan.reason, undefined, `${environment} edit is accepted`);
  const expected = source.replace(target, replacement);
  assert.equal(plan.source, expected, `${environment} edit changes only the selected text`);
  assert.equal(serialize(schema.nodeFromJSON(parse(expected, "latex")).toJSON(), "latex"), expected, `${environment} edited source reparses losslessly`);
  return plan.source;
}

test("spacing environment edits prose while retaining its factor and delimiters", () => {
  const source = "\\begin{spacing}{1.5}\nQuoted passage with one and a half spacing.\n\\end{spacing}";
  assert.equal(edit(source, "spacing", "one and a half", "double"), source.replace("one and a half", "double"));
});

test("landscape environment exposes section title and body as separate editable text", () => {
  const source = "\\begin{landscape}\n  \\section{Wide results table}\n  Long table content goes here.\n\\end{landscape}";
  const { container } = containerFor(source, "landscape");
  assert.equal(container.firstChild.type.name, "heading", "section keeps heading semantics and typography");
  assert.equal(container.child(1).type.name, "paragraph", "following prose is independently editable");
  assert.equal(edit(source, "landscape", "Wide results", "Detailed results"), source.replace("Wide results", "Detailed results"));
  assert.equal(edit(source, "landscape", "Long table content", "The table content"), source.replace("Long table content", "The table content"));
});

test("flushright environment keeps its body editable and wrappers exact", () => {
  const source = "\\begin{flushright}\nWritten in March 2026\n\\end{flushright}";
  assert.equal(edit(source, "flushright", "March 2026", "April 2026"), source.replace("March 2026", "April 2026"));
});

test("quotation paragraphs remain editable across preserved paragraph spacing", () => {
  const source = "\\begin{quotation}\nRainfall is the main driver of yield in this region.\n\nSecond paragraph preserves the quoted spacing.\n\\end{quotation}";
  assert.equal(edit(source, "quotation", "main driver", "strongest driver"), source.replace("main driver", "strongest driver"));
});

test("verse keeps TeX line breaks as source atoms while editing words", () => {
  const source = "\\begin{verse}\nRain falls on the field\\\\\nand the maize grows tall.\n\\end{verse}";
  const { doc, container } = containerFor(source, "verse");
  const breaks = [];
  container.descendants(node => { if (node.type.name === "hard_break") breaks.push(node.attrs.raw); });
  assert.deepEqual(breaks, ["\\\\\n"], "the verse line break remains one exact native atom");
  assert.equal(edit(source, "verse", "maize", "corn"), source.replace("maize", "corn"));
  assert.ok(serialize(doc.toJSON(), "latex").includes("field\\\\\nand"), "original line break bytes are retained");
});
