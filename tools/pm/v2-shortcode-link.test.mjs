import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function inlineObjects(snapshot) {
  return snapshot.blocks.flatMap(block => (block.inline || []).filter(item => item.kind === "opaque"));
}
for (const link of [
  '[{{< meta display >}}](https://example.test/{{< meta route >}})',
  '[Literal label](https://example.test/{{< meta route >}})',
  '[{{< meta display >}}](https://example.test/fixed "Kept title")',
  '[{{< meta display >}}][reference]',
]) {
  test(`Quarto generated link has one exact native owner: ${link}`, () => {
    let source = `Before ${link} after.`, snapshot = parseDocument(source, "quarto");
    const at = source.indexOf(link), end = at + link.length;
    const owners = inlineObjects(snapshot);
    assert.equal(owners.length, 1);
    assert.equal(owners[0].from, at);
    assert.equal(owners[0].to, end);
    assert.equal(source.slice(owners[0].from, owners[0].to), link);
    assert.equal(snapshot.fields.some(field => field.from < end && field.to > at), false,
      "neither generated label nor generated destination is editable prose");
    for (const [needle, next] of [["Before", "Earlier"], ["after", "later"]]) {
      const start = source.indexOf(needle), field = snapshot.fields.find(field => field.from <= start && field.to >= start + needle.length);
      assert.equal(Boolean(field), true, "adjacent literal prose stays directly editable");
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: start - field.from, to: start - field.from + needle.length, text: next });
      assert.equal(Boolean(plan), true);
      assert.equal(plan.source, source.slice(0, start) + next + source.slice(start + needle.length));
      source = plan.source;
      snapshot = parseDocument(source, "quarto");
      const owner = inlineObjects(snapshot)[0];
      assert.equal(source.slice(owner.from, owner.to), link);
    }
  });
}
test("ordinary invalid destinations remain literal; valid literal labels stay editable", () => {
  const invalid = "Before [manual](see the appendix) after.";
  assert.equal(parseDocument(invalid, "quarto").fields.map(field => field.value ?? field.text).join(""), invalid);
  const source = 'Before [manual](https://example.test/fixed "Kept title") after.';
  const snapshot = parseDocument(source, "quarto"), field = snapshot.fields.find(field => field.text === "manual");
  assert.equal(Boolean(field), true);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 6, text: "guide" });
  assert.equal(plan.source, source.replace("manual", "guide"));
});
test("an unmatched generated destination cannot consume the next paragraph", () => {
  const source = "Before [{{< meta display >}}](https://example.test/{{< meta route >}}\n\nAfter prose.";
  const snapshot = parseDocument(source, "quarto"), at = source.indexOf("After");
  assert.equal(snapshot.fields.some(field => field.from <= at && field.to >= at + 5), true);
});
