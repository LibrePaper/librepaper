import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { styleDelimiter } from "../../web/src/lib/prosemirror-shared/styles.js";

for (const format of ["latex", "typst", "markdown", "quarto"]) for (const mark of ["superscript", "subscript"]) {
  test(`${format} ${mark}: native insertion, projection, typing and removal preserve neighbors`, () => {
    let snapshot = parseDocument("H2O remains.\n\nFollowing prose.", format);
    const field = snapshot.fields[0], [open, close] = styleDelimiter(format, mark);
    const marked = `H${open}2${close}O remains.\n\nFollowing prose.`;
    const plan = planEdit(snapshot, { kind: "mark", id: field.id, from: 1, to: 2, mark });
    assert.equal(plan?.source, marked);
    snapshot = parseDocument(marked, format);
    let target = snapshot.fields.find(field => field.text === "2");
    assert.equal(target.marks.includes(mark), true);
    const { doc, visualFields } = projection(snapshot), range = visualFields.find(entry => entry.field === target)?.range;
    assert.ok(range);
    assert.equal(range.to - range.from, 1);
    let projected = false;
    doc.descendants(node => { if (node.isText && node.text === "2" && node.marks.some(item => item.type.name === mark)) projected = true; });
    assert.equal(projected, true);
    const edited = marked.replace(`${open}2${close}`, `${open}23${close}`);
    assert.equal(planEdit(snapshot, { kind: "replace", id: target.id, from: 1, to: 1, text: "3" })?.source, edited);
    snapshot = parseDocument(edited, format);
    target = snapshot.fields.find(field => field.text === "23");
    const unmarked = planEdit(snapshot, { kind: "mark", id: target.id, from: 0, to: 2, mark });
    assert.equal(unmarked?.source, "H23O remains.\n\nFollowing prose.");
    snapshot = parseDocument(unmarked.source, format);
    target = snapshot.fields.find(field => field.text.includes("Following"));
    assert.equal(planEdit(snapshot, { kind: "replace", id: target.id, from: 9, to: 9, text: "X" })?.source,
      "H23O remains.\n\nFollowingX prose.");
  });
  test(`${format} ${mark}: repeated native wrappers retain exact identity`, () => {
    const [open, close] = styleDelimiter(format, mark);
    const source = `Before ${open}same${close} and ${open}same${close} after.`;
    const snapshot = parseDocument(source, format), target = snapshot.fields.filter(field => field.text === "same")[1];
    assert.ok(target);
    assert.equal(planEdit(snapshot, { kind: "replace", id: target.id, from: 0, to: 4, text: "next" })?.source,
      `Before ${open}same${close} and ${open}next${close} after.`);
  });
}
for (const format of ["markdown", "quarto"]) test(`${format}: scripts refuse invalid spaces while literal footnotes stay editable`, () => {
  let snapshot = parseDocument("Two words.", format);
  assert.equal(planEdit(snapshot, { kind: "mark", id: snapshot.fields[0].id, from: 0, to: 9, mark: "superscript" }), null);
  snapshot = parseDocument("Before ^two words^ and ^[footnote] after.", format);
  assert.equal(snapshot.fields.some(field => field.text.includes("two words")), false);
  const note = snapshot.fields.find(field => field.text === "footnote");
  assert.ok(note);
  assert.ok(note.extents.some(extent => extent.note === true));
  assert.equal(planEdit(snapshot, { kind: "replace", id: note.id, from: 0, to: 8, text: "remark" })?.source, "Before ^two words^ and ^[remark] after.");
  snapshot = parseDocument("H~2~O", format);
  const field = snapshot.fields.find(field => field.text === "2");
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 1, to: 1, text: " " })?.source, String.raw`H~2\ ~O`);
});
test("computed script calls and overridden LaTeX commands remain protected", () => {
  const typst = parseDocument("Before #super(counter.next()) after.", "typst");
  assert.equal(typst.fields.some(field => field.text.includes("counter")), false);
  const latex = parseDocument(String.raw`\renewcommand{\textsuperscript}[1]{#1}
Before \textsuperscript{code} after.`, "latex");
  assert.equal(latex.fields.some(field => field.text === "code"), false);
});
