import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

function objects(blocks) {
  return blocks.flatMap(block => [...(block.kind === "opaque" ? [block] : []),
    ...(block.inline || []).filter(item => item.kind === "opaque"), ...objects(block.children || [])]);
}
for (const newline of ["\n", "\r\n"]) {
  test(`description bodies edit without changing protected optional labels (${JSON.stringify(newline)})`, () => {
    const source = ["\\begin{document}", "\\begin{description}",
      "  \\item[First label] Repeated body.", "  \\item[\\textbf{Unsafe label}] Repeated body.",
      "\\end{description}", "", "\\citet{Example2026} give a useful checklist.", "\\end{document}", ""].join(newline);
    const snapshot = parseDocument(source, "latex"), repeated = snapshot.fields.filter(field => field.text.trim() === "Repeated body.");
    assert.equal(repeated.length, 2);
    assert.equal(objects(snapshot.blocks).some(item => source.slice(item.from, item.to) === "[\\textbf{Unsafe label}]"), true);
    assert.equal(snapshot.fields.some(field => field.text.includes("Unsafe label")), false);
    const second = repeated[1], from = second.text.indexOf("Repeated");
    assert.equal(planEdit(snapshot, { kind: "split", id: second.id, from: from + 4 }) === null, true);
    assert.equal(planEdit(snapshot, { kind: "split", id: repeated[0].id, from: 0 }) === null, true);
    const plan = planEdit(snapshot, { kind: "replace", id: second.id, from, to: from + 8, text: "Updated" });
    const at = source.lastIndexOf("Repeated body.");
    const expected = source.slice(0, at) + "Updated" + source.slice(at + 8);
    assert.equal(plan?.source, expected);
    assert.equal(plan?.changes.length, 1);
    const fresh = parseDocument(expected, "latex"), following = fresh.fields.find(field => field.text.includes("give a useful checklist."));
    assert.equal(Boolean(following), true);
    assert.equal(objects(fresh.blocks).some(item => expected.slice(item.from, item.to) === "\\citet{Example2026}"), true);
    const offset = following.text.indexOf("useful");
    const next = planEdit(fresh, { kind: "replace", id: following.id, from: offset, to: offset + 6, text: "short" });
    assert.equal(next?.source, expected.replace("useful", "short"));
  });
}
test("description without labels and unknown environments retain safe ownership", () => {
  const source = "\\begin{description}\n\\item Literal body.\n\\end{description}\n\n\\begin{unknownnote}\nHidden body.\n\\end{unknownnote}\n";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("Literal body.")), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("Hidden body.")), false);
  assert.equal(objects(snapshot.blocks).some(item => source.slice(item.from, item.to).includes("\\begin{unknownnote}")), true);
});
test("an unclosed optional label leaves the complete description protected", () => {
  const source = "\\begin{description}\n\\item[Broken label Body.\n\\end{description}\n";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("Body.")), false);
  assert.equal(objects(snapshot.blocks).some(item => source.slice(item.from, item.to).includes("Broken label")), true);
});

for (const newline of ["\n", "\r\n"]) {
  test(`literal description labels edit and reparse without changing optional syntax ${JSON.stringify(newline)}`, () => {
    const source = ["\\begin{description}", "  \\item[Repeated label] First body.",
      "  \\item[Repeated label] Second body.", "\\end{description}", "", "Following."].join(newline);
    const snapshot = parseDocument(source, "latex"), labels = snapshot.fields.filter(field => field.text === "Repeated label");
    assert.equal(labels.length, 2);
    const label = labels[1], plan = planEdit(snapshot, { kind: "replace", id: label.id, from: 9, to: 14, text: "name" });
    const at = source.lastIndexOf("Repeated label"), expected = source.slice(0, at) + "Repeated name" + source.slice(at + 14);
    assert.equal(plan?.source, expected);
    assert.equal(plan?.changes.length, 1);
    const fresh = parseDocument(expected, "latex"), updated = fresh.fields.find(field => field.text === "Repeated name");
    assert.equal(Boolean(updated?.option), true);
    const escaped = planEdit(fresh, { kind: "replace", id: updated.id, from: 8, to: 8, text: "%" });
    assert.equal(escaped?.source, expected.replace("Repeated name", "Repeated\\% name"));
    const escapedFresh = parseDocument(escaped.source, "latex");
    const escapedLabel = escapedFresh.fields.find(field => field.text === " name" && field.option);
    assert.equal(Boolean(escapedLabel), true);
    assert.equal(planEdit(escapedFresh, { kind: "replace", id: escapedLabel.id, from: 5, to: 5, text: "X" })?.source,
      escaped.source.replace("\\% name", "\\% nameX"));
    const following = fresh.fields.find(field => field.text === "Following.");
    assert.equal(planEdit(fresh, { kind: "replace", id: following.id, from: 9, to: 9, text: "X" })?.source, expected.replace("Following.", "FollowingX."));
    for (const text of ["]", "[", "\n", "\r\n"]) {
      assert.equal(planEdit(fresh, { kind: "replace", id: updated.id, from: 2, to: 2, text }) === null, true);
    }
    for (const kind of ["split", "join", "mark"]) {
      assert.equal(planEdit(fresh, { kind, id: updated.id, from: 0, to: 4, mark: "strong" }) === null, true);
    }
    assert.equal(planEdit({ ...fresh, source: expected.replace("Repeated name", "Changed! name") },
      { kind: "replace", id: updated.id, from: 2, to: 2, text: "x" }) === null, true);
  });
}
test("only description literal labels are exposed, other optional arguments stay protected", () => {
  const source = "\\begin{description}\n\\item[\\unknown{Label}] Body.\n\\end{description}\n\n\\begin{theorem}[Hidden option]\nVisible body.\n\\end{theorem}\n";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("Label") || field.text.includes("Hidden option")), false);
  assert.equal(snapshot.fields.some(field => field.text.includes("Visible body.")), true);
});


test("description label spacing keeps projection offsets exact and cross-boundary copying owns brackets", () => {
  const source = "\\begin{description}\n\\item[Label] Body.\n\\end{description}\n";
  const snapshot = parseDocument(source, "latex"), label = snapshot.fields.find(field => field.text === "Label");
  const body = snapshot.fields.find(field => field.text.trim() === "Body.");
  assert.equal(Boolean(label?.optionEnd), true);
  const projected = projection(snapshot), labelRange = projected.visualFields.find(entry => entry.field === label)?.range, bodyRange = projected.visualFields.find(entry => entry.field === body)?.range;
  assert.equal(labelRange.to - labelRange.from, label.text.length);
  assert.equal(bodyRange.from, labelRange.to, "spacing introduces no source-less PM character");
  const marked = projected.doc.nodeAt(labelRange.from);
  assert.equal(marked.marks.some(mark => mark.type.name === "option_end"), true);
  assert.equal(JSON.stringify(marked.marks.find(mark => mark.type.name === "option_end").type.spec.toDOM()),
    JSON.stringify(["span", { class: "pmv2-option-end" }, 0]));
  const labelOnly = sourceRange(snapshot, [{ id: label.id, from: 0, to: label.text.length }]);
  assert.equal(source.slice(labelOnly.from, labelOnly.to), "Label");
  const crossing = sourceRange(snapshot, [{ id: label.id, from: 2, to: label.text.length }, { id: body.id, from: 0, to: 2 }]);
  assert.equal(source.slice(crossing.from, crossing.to), "[Label] Bo");
});
