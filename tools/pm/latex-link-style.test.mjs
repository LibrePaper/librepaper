import assert from "node:assert/strict";
import test from "node:test";
import { literalLatexLinkLabel } from "../../web/src/lib/prosemirror/links.js";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const address = "https://example.org/doc#section.3";
for (const label of [String.raw`\emph{Document title}`, String.raw`Read \textbf{this \emph{Document title}} now`, String.raw`Read \emph{Document title} \& notes`]) {
  test(`styled href prose retains exact wrappers: ${label}`, () => {
    let source = `Before \\href{${address}}{${label}} after.`;
    for (const [needle, replacement] of [["Document", "Revised"], ["title", "manual"], ["Revised", "New"], ["after", "later"]]) {
      const doc = schema.nodeFromJSON(parse(source, "latex"));
      assert.equal(serialize(doc.toJSON(), "latex"), source);
      let from;
      doc.descendants((node, pos) => { if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle); });
      assert.equal(Number.isInteger(from), true);
      const map = createPositionMap(doc, source, "latex");
      assert.equal(map.toSource(from, 1), source.indexOf(needle));
      const before = EditorState.create({ schema, doc });
      const transaction = before.tr.insertText(replacement, from, from + needle.length);
      const plan = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
      assert.equal(plan.reason, undefined);
      assert.equal(plan.source, source.replace(needle, replacement));
      source = plan.source;
    }
  });
}
test("unsupported href label content stays one exact native object", () => {
  for (const label of [String.raw`Text $x$`, String.raw`Text \unknown{other}`, String.raw`\href{inner}{nested}`, String.raw`\underline{Other}`, String.raw`\emph{A {B}}`,
    String.raw`\emph{A $broken}`, String.raw`\emph{A & B}`,
    String.raw`\emph{A \\ B}`, "\\emph{A\nB}", String.raw`\emph{A_thing}`]) {
    const link = `\\href{${address}}{${label}}`;
    const doc = schema.nodeFromJSON(parse(`Before ${link} after.`, "latex"));
    const atoms = [];
    doc.descendants(node => { if (["raw_inline", "raw_block"].includes(node.type.name)) atoms.push(node.attrs.value); });
    assert.equal(atoms.some(value => value.includes(link)), true);
    assert.equal(serialize(doc.toJSON(), "latex"), `Before ${link} after.`);
  }
});

test("typing an ampersand inside emphasis stays escaped through the next edits", () => {
  let source = String.raw`Before \href{https://example.org}{Read \emph{Document title} now} after.`;
  for (const [needle, replacement, spelling] of [["Document", "Doc & notes", "Doc \\& notes"], ["title", "manual", "manual"], ["notes", "details", "details"]]) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    let from;
    doc.descendants((node, pos) => { if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle); });
    assert.equal(Number.isInteger(from), true);
    const before = EditorState.create({ schema, doc });
    const transaction = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
    assert.equal(plan.reason, undefined);
    assert.equal(plan.source, source.replace(needle, spelling));
    source = plan.source;
    assert.equal(serialize(parse(source, "latex"), "latex"), source);
  }
});

test("a comment consuming the closing braces stays hidden and round-trips", () => {
  const source = String.raw`Before \href{https://example.org}{\emph{A % private commentary}}
After.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(doc.textContent.includes("private commentary"), false);
});

test("repeated style nesting and nested links stay protected", () => {
  for (const label of [String.raw`\emph{A \emph{B}}`, String.raw`\textbf{A \textbf{B}}`, String.raw`\emph{A \href{https://inner.example}{B}}`]) {
    const link = `\\href{https://example.org}{${label}}`;
    const source = `Before ${link} after.`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    const atoms = [];
    doc.descendants(node => { if (["raw_inline", "raw_block"].includes(node.type.name)) atoms.push(node.attrs.value); });
    assert.equal(atoms.some(value => value.includes(link)), true);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
});

test("literal href grammar declines excessive style nesting", () => {
  const label = "\\emph{".repeat(10) + "A" + "}".repeat(10);
  assert.equal(literalLatexLinkLabel(label), false);
});
