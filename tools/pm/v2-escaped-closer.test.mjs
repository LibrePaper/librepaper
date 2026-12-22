import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
for (const format of ["markdown", "quarto"]) {
  test(`${format}: escaped literal star immediately before strong closer retains both marks`, () => {
    const source = String.raw`Before **B\*** and *soft* after.`;
    const parsed = parseDocument(source, format);
    assert.equal(parsed.fields.map(field => field.value ?? field.text).join(""), "Before B* and soft after.");
    const bold = parsed.fields.find(field => field.text === "B"), star = parsed.fields.find(field => field.value === "*"), soft = parsed.fields.find(field => field.text === "soft");
    assert.ok(bold); assert.ok(star); assert.ok(soft);
    assert.deepEqual(bold.marks, ["strong"]);
    assert.deepEqual(star.marks, ["strong"]);
    assert.deepEqual(soft.marks, ["em"]);
    assert.equal(source.slice(star.from, star.to), String.raw`\*`);
    const first = planEdit(parsed, { kind: "replace", id: bold.id, from: 0, to: 1, text: "C" });
    assert.equal(first?.source, source.replace("**B", "**C"));
    const fresh = parseDocument(first.source, format), next = fresh.fields.find(field => field.text === "soft");
    assert.equal(planEdit(fresh, { kind: "replace", id: next.id, from: 0, to: 4, text: "gentle" })?.source, first.source.replace("soft", "gentle"));
  });
  test(`${format}: em and underscore closers may follow their escaped literal marker`, () => {
    for (const source of [String.raw`Before *B\** after.`, String.raw`Before _B\__ after.`]) {
      const parsed = parseDocument(source, format), escaped = parsed.fields.find(field => field.value != null);
      assert.ok(escaped);
      assert.deepEqual(escaped.marks, ["em"]);
      assert.deepEqual(parsed.fields.find(field => field.text === "B").marks, ["em"]);
    }
  });
  test(`${format}: unescaped longer closing runs do not acquire new style meaning`, () => {
    for (const source of ["Before **Bold*** after.", String.raw`Before **B\\*** after.`]) {
      const parsed = parseDocument(source, format);
      assert.equal(parsed.fields.some(field => field.marks.includes("strong")), false);
      assert.equal(parsed.source, source);
    }
  });
  test(`${format}: same escape boundary in a pipe cell retains native table bytes`, () => {
    const source = String.raw`| Target | **B\*** and *soft* |` + "\n|---|---|\n|Other|Value|";
    const parsed = parseDocument(source, format), escaped = parsed.fields.find(field => field.value === "*");
    assert.ok(escaped);
    assert.deepEqual(escaped.marks, ["strong"]);
    const bold = parsed.fields.find(field => field.text === "B");
    assert.equal(planEdit(parsed, { kind: "replace", id: bold.id, from: 0, to: 1, text: "C" })?.source, source.replace("**B", "**C"));
  });
}
