import { Transform } from "prosemirror-transform";
import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const locate = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const offset = node.text.indexOf(needle);
    if (offset >= 0) found = { from: pos + offset, to: pos + offset + needle.length, node };
  });
  assert(found, `missing text: ${needle}`);
  return found;
};

function editAndPlan(doc, source, format, needle, replacement) {
  const range = locate(doc, needle);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({
    before: state,
    after: state.apply(transaction),
    source,
    format,
    map: createPositionMap(doc, source, format),
    transactions: [transaction],
  });
  assert.equal(result.reason, undefined, `${format} should accept an ordinary nested-emphasis text edit`);
  return result.source;
}

test("Markdown and Quarto nest bold outside emphasis and preserve native syntax through edits", () => {
  for (const format of ["markdown", "quarto"]) {
    const body = "A **robust *and* stable** result. Then *a **inner** c* remains readable.";
    const source = format === "quarto" ? `---\ntitle: Nested emphasis\n---\n\n${body}\n` : `${body}\n`;
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);

    const robust = locate(doc, "robust").node.marks.map(mark => mark.type.name);
    const andMarks = locate(doc, "and").node.marks;
    const stable = locate(doc, "stable").node.marks.map(mark => mark.type.name);
    const reverse = locate(doc, "inner").node.marks;
    assert.deepEqual(robust, ["strong"]);
    assert.deepEqual(andMarks.map(mark => mark.type.name), ["strong", "em"]);
    assert.deepEqual(andMarks.map(mark => mark.attrs.sourceOrder), [0, 1]);
    assert.deepEqual(stable, ["strong"]);
    assert.deepEqual(reverse.map(mark => mark.type.name), ["strong", "em"]);
    assert.deepEqual(reverse.map(mark => mark.attrs.sourceOrder), [1, 0]);

    const afterEmphasis = editAndPlan(doc, source, format, "and", "also");
    assert.equal(afterEmphasis, source.replace("and", "also"));
    assert.equal(serialize(schema.nodeFromJSON(parse(afterEmphasis, format)).toJSON(), format), afterEmphasis);

    const afterReverse = editAndPlan(doc, source, format, "inner", "bold");
    assert.equal(afterReverse, source.replace("**inner**", "**bold**"));
    assert.equal(serialize(schema.nodeFromJSON(parse(afterReverse, format)).toJSON(), format), afterReverse);
  }
});

test("simple Markdown and Org emphasis keep their existing parse shape", () => {
  const markdown = schema.nodeFromJSON(parse("*one* and **bold**", "markdown"));
  assert.deepEqual(locate(markdown, "one").node.marks.map(mark => ({
    type: mark.type.name, attrs: { ...mark.attrs },
  })), [{ type: "em", attrs: { sourceOpen: "*", sourceClose: "*", sourceId: null, sourceOrder: null } }]);
  assert.equal(serialize(markdown.toJSON(), "markdown"), "*one* and **bold**");

  const org = schema.nodeFromJSON(parse("*strong* /emphasis/", "org"));
  assert.deepEqual(locate(org, "strong").node.marks.map(mark => mark.type.name), ["strong"]);
  assert.deepEqual(locate(org, "emphasis").node.marks.map(mark => mark.type.name), ["em"]);
  assert.equal(serialize(org.toJSON(), "org"), "*strong* /emphasis/");
});

test("unmatched Markdown and Quarto emphasis delimiters remain literal", () => {
  const malformed = "*bold stuff *blah blah";
  for (const format of ["markdown", "quarto"]) {
    const source = format === "quarto" ? `---\ntitle: Literal delimiters\n---\n\n${malformed}` : malformed;
    const doc = schema.nodeFromJSON(parse(source, format));
    const literal = locate(doc, malformed);
    assert.deepEqual(literal.node.marks.map(mark => mark.type.name), [], `${format}: unmatched delimiters do not create emphasis`);
    assert.equal(serialize(doc.toJSON(), format), source, `${format}: malformed delimiter text round trips exactly`);
  }
});

test("malformed emphasis stays literal beside valid emphasis and inline math", () => {
  const source = "*bold stuff *blah blah; **valid** and $x + 1$.";
  for (const format of ["markdown", "quarto"]) {
    const document = format === "quarto" ? `---\ntitle: Mixed inline syntax\n---\n\n${source}` : source;
    const doc = schema.nodeFromJSON(parse(document, format));
    assert.deepEqual(locate(doc, "bold stuff ").node.marks.map(mark => mark.type.name), []);
    assert.deepEqual(locate(doc, "valid").node.marks.map(mark => mark.type.name), ["strong"]);
    assert.match(JSON.stringify(doc.toJSON()), /math_inline/);
    assert.equal(serialize(doc.toJSON(), format), document);
  }
});
const caption = "*Mean treatment effects across 500 simulations. *Whiskers* show one standard error. The dashed line marks the true effect.*";
function editWord(source, format, from, to) {
  const doc = schema.nodeFromJSON(parse(source, format));
  let range;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const offset = node.text.indexOf(from);
    if (offset >= 0) range = { from: pos + offset, to: pos + offset + from.length, marks: node.marks };
  });
  assert.ok(range, `found editable text ${from}`);
  const changed = new Transform(doc).replaceWith(range.from, range.to, schema.text(to, range.marks));
  return { doc: changed.doc, output: serialize(changed.doc.toJSON(), format) };
}

for (const format of ["markdown", "quarto"]) {
  test(`${format} nested emphasis round-trips and keeps both levels while editing`, () => {
    const source = `Before ${caption} after.`;
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    const found = [];
    doc.descendants(node => { if (node.isText && node.text === "Whiskers") found.push(node); });
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].marks.map(mark => mark.type.name).sort(), ["em", "em_nested"].sort());
    assert.equal(editWord(source, format, "Whiskers", "Spikes").output, source.replace("Whiskers", "Spikes"));
  });

  test(`${format} nested emphasis stays editable in a figure caption`, () => {
    const source = `![${caption}](simulation.png)\n`;
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(serialize(doc.toJSON(), format), source);
    const changed = editWord(source, format, "Whiskers", "Spikes").output;
    assert.equal(changed, source.replace("Whiskers", "Spikes"));
  });
}
