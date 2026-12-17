import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

const formats = ["latex", "typst", "markdown", "quarto"];
const field = (snapshot, text) => snapshot.fields.find(item => item.text === text);
function expectEdit(snapshot, operation, expected) {
  const original = JSON.stringify(snapshot);
  const result = planEdit(snapshot, operation);
  assert.equal(result !== null, true);
  assert.equal(result.source, expected);
  assert.equal(JSON.stringify(snapshot), original, "snapshots remain immutable");
  let actual = snapshot.source;
  for (const change of [...result.changes].reverse()) {
    assert.equal(actual.slice(change.from, change.to), change.expected);
    actual = actual.slice(0, change.from) + change.insert + actual.slice(change.to);
  }
  assert.equal(actual, expected);
  assert.equal(Number.isInteger(result.caret) && result.caret >= 0 && result.caret <= expected.length, true);
  return result;
}
for (const format of formats) {
  test(`${format}: replacement is local, byte guarded and immutable`, () => {
    const source = "Alpha beta.\n\nAlpha beta.\n";
    const snapshot = parseDocument(source, format), owner = snapshot.fields[1];
    const result = expectEdit(snapshot, { kind: "replace", id: owner.id, from: 6, to: 10, text: "words" }, "Alpha beta.\n\nAlpha words.\n");
    assert.deepEqual(result.changes, [{ from: owner.from + 6, to: owner.from + 10, expected: "beta", insert: "words" }]);
    assert.equal(planEdit({ ...snapshot, source: source.slice(0, owner.from) + "Omega beta.\n" }, { kind: "replace", id: owner.id, from: 6, to: 10, text: "x" }), null);
  });
  test(`${format}: punctuation stays readable and native specials escape`, () => {
    const snapshot = parseDocument("Alpha beta.\n", format), owner = snapshot.fields[0];
    expectEdit(snapshot, { kind: "replace", id: owner.id, from: 5, to: 5, text: "., -" }, "Alpha., - beta.\n");
    const insert = format === "latex" ? String.raw`\#\% \&\_` : format === "typst" ? String.raw`\#% &\_` : String.raw`\#% &\_`;
    expectEdit(snapshot, { kind: "replace", id: owner.id, from: 5, to: 5, text: "#% &_" }, `Alpha${insert} beta.\n`);
  });
  test(`${format}: grapheme interiors and malformed text decline`, () => {
    const snapshot = parseDocument("A e\u0301 👩‍🔬 🇨🇦 Z.\n", format), owner = snapshot.fields[0];
    for (const at of [owner.text.indexOf("e") + 1, owner.text.indexOf("👩") + 1, owner.text.indexOf("👩") + 2, owner.text.indexOf("🇨") + 2]) {
      assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: at, to: at, text: "x" }), null);
    }
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: 0, to: 0, text: "\ud800" }), null);
    expectEdit(snapshot, { kind: "replace", id: owner.id, from: 2, to: 4, text: "é" }, "A é 👩‍🔬 🇨🇦 Z.\n");
  });
  test(`${format}: split and join own only a paragraph separator`, () => {
    const source = "Alpha\n\nbeta.\n", snapshot = parseDocument(source, format);
    expectEdit(snapshot, { kind: "join", id: field(snapshot, "beta.").id }, "Alphabeta.\n");
    expectEdit(snapshot, { kind: "split", id: field(snapshot, "Alpha").id, from: 2 }, "Al\n\npha\n\nbeta.\n");
    const marked = parseDocument(format === "latex" ? String.raw`\textbf{Alpha}` : format === "typst" ? "*Alpha*" : "**Alpha**", format);
    assert.equal(planEdit(marked, { kind: "split", id: marked.fields[0].id, from: 2 }), null);
  });
  test(`${format}: marks wrap exactly the selected literal bytes`, () => {
    const snapshot = parseDocument("Alpha beta.\n", format), owner = snapshot.fields[0];
    const open = format === "latex" ? "\\textbf{" : format === "typst" ? "*" : "**", close = format === "latex" ? "}" : open;
    expectEdit(snapshot, { kind: "mark", id: owner.id, from: 0, to: 5, mark: "strong" }, `${open}Alpha${close} beta.\n`);
    assert.equal(planEdit(snapshot, { kind: "mark", id: owner.id, from: 0, to: 6, mark: "em" }), null);
  });
  test(`${format}: a nested literal run retains all native wrappers`, () => {
    const source = format === "latex" ? String.raw`Before \textbf{Outer \emph{Inner words} tail} after.`
      : format === "typst" ? "Before *Outer _Inner words_ tail* after." : "Before **Outer _Inner words_ tail** after.";
    const snapshot = parseDocument(source, format), owner = field(snapshot, "Inner words");
    assert.equal(Boolean(owner), true);
    expectEdit(snapshot, { kind: "replace", id: owner.id, from: 6, to: 11, text: "text" }, source.replace("Inner words", "Inner text"));
  });
  test(`${format}: split continues an explicit native item marker`, () => {
    const source = format === "latex" ? "\\begin{itemize}\n\\item Alpha beta.\n\\end{itemize}\n" : "- Alpha beta.\n";
    const snapshot = parseDocument(source, format), owner = field(snapshot, "Alpha beta.");
    const marker = format === "latex" ? "\\item " : "- ";
    expectEdit(snapshot, { kind: "split", id: owner.id, from: 5 }, source.replace("Alpha beta.", `Alpha\n${marker} beta.`));
  });
}
for (const format of ["markdown", "quarto", "typst"]) {
  test(`${format}: deleting a prefix cannot expose a list marker or duplicate the suffix`, () => {
    const snapshot = parseDocument("X1. item\n", format), owner = snapshot.fields[0];
    expectEdit(snapshot, { kind: "replace", id: owner.id, from: 0, to: 1, text: "" }, "1\\. item\n");
  });
}
test("unsupported operations and crossing source ownership decline", () => {
  const snapshot = parseDocument("Alpha\n\nbeta.\n", "markdown"), owner = snapshot.fields[0];
  for (const operation of [{ kind: "unknown", id: owner.id }, { kind: "replace", id: "missing", from: 0, to: 1, text: "x" },
    { kind: "replace", id: owner.id, from: 0, to: 100, text: "x" }, { kind: "replace", id: owner.id, from: 0, to: 1, text: "x\ny" }]) {
    assert.equal(planEdit(snapshot, operation), null);
  }
});

test("CRLF paragraph operations keep native line endings", () => {
  const source = "Alpha\r\n\r\nbeta.\r\n", snapshot = parseDocument(source, "markdown");
  expectEdit(snapshot, { kind: "split", id: field(snapshot, "Alpha").id, from: 2 }, "Al\r\n\r\npha\r\n\r\nbeta.\r\n");
  expectEdit(snapshot, { kind: "join", id: field(snapshot, "beta.").id }, "Alphabeta.\r\n");
});
test("joining paragraphs never removes a hidden native comment", () => {
  const source = "Alpha\n\n<!-- hidden -->\n\nbeta.\n", snapshot = parseDocument(source, "markdown");
  assert.equal(planEdit(snapshot, { kind: "join", id: field(snapshot, "beta.").id }), null);
  expectEdit(snapshot, { kind: "replace", id: field(snapshot, "beta.").id, from: 0, to: 4, text: "Beta" }, source.replace("beta", "Beta"));
});
test("literal table cells edit without rebuilding rows and decline structural edits", () => {
  const source = "|Cell|Value|\n|---|---|\n|Other|Two|\n", snapshot = parseDocument(source, "markdown");
  const owner = field(snapshot, "Other");
  assert.equal(owner?.kind, "cell");
  expectEdit(snapshot, { kind: "replace", id: owner.id, from: 0, to: 5, text: "Next" }, source.replace("Other", "Next"));
  assert.equal(planEdit(snapshot, { kind: "split", id: owner.id, from: 2 }), null);
  assert.equal(planEdit(snapshot, { kind: "join", id: owner.id }), null);
});
test("a literal word after a TeX logo keeps the native command terminated", () => {
  const source = String.raw`Text \LaTeX.`, snapshot = parseDocument(source, "latex"), owner = field(snapshot, ".");
  expectEdit(snapshot, { kind: "replace", id: owner.id, from: 0, to: 1, text: "X" }, String.raw`Text \LaTeX{}X`);
});
