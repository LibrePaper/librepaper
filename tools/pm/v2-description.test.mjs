import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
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
  const source = "\\begin{description}\n\\item Literal body.\n\\end{description}\n\n\\begin{mindflow}\nHidden body.\n\\end{mindflow}\n";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("Literal body.")), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("Hidden body.")), false);
  assert.equal(objects(snapshot.blocks).some(item => source.slice(item.from, item.to).includes("\\begin{mindflow}")), true);
});
test("an unclosed optional label leaves the complete description protected", () => {
  const source = "\\begin{description}\n\\item[Broken label Body.\n\\end{description}\n";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("Body.")), false);
  assert.equal(objects(snapshot.blocks).some(item => source.slice(item.from, item.to).includes("Broken label")), true);
});
