import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { markdownCitationEnd } from "../../web/src/lib/compiler-visual/source/markdown-native.js";

for (const format of ["markdown", "quarto"]) {
  for (const key of ["sec-layers", "sec:qualified.part-2", "author.2024+part", "sec_part:one.two"]) {
    test(`${format}: bare ${key} keeps qualified key and exposes final punctuation`, () => {
      let source = `See @${key}. Next words.\n\nFollowing.`;
      let snapshot = parseDocument(source, format);
      const at = source.indexOf("@"), end = at + key.length + 1;
      assert.equal(markdownCitationEnd(source, at), end);
      assert.equal(snapshot.fields.some(field => field.from <= end && field.to > end && field.text.includes(".")), true);
      assert.equal(snapshot.fields.some(field => field.from < end && field.to > at), false);
      let field = snapshot.fields.find(field => field.from === end);
      for (const operation of [{ from: 0, to: 1, text: "X" }, { from: 1, to: 2, text: "" }, { from: 1, to: 2, text: "X" }]) {
        assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, ...operation }), null, "letters cannot become part of the protected key");
      }
      let plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "!" });
      source = source.replace(`@${key}.`, `@${key}!`);
      assert.equal(plan?.source, source);
      snapshot = parseDocument(source, format);
      field = snapshot.fields.find(field => field.text.includes("Next words"));
      const local = field.text.indexOf("Next") + 4;
      plan = planEdit(snapshot, { kind: "replace", id: field.id, from: local, to: local, text: "X" });
      source = source.replace("Next", "NextX");
      assert.equal(plan?.source, source);
      snapshot = parseDocument(source, format);
      field = snapshot.fields.find(field => field.text === "Following.");
      assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 9, to: 9, text: "Y" })?.source, source.replace("Following", "FollowingY"));
    });
  }
  test(`${format}: punctuation deletion is safe when whitespace still terminates the key`, () => {
    const source = "See @sec:one.part. Next.", snapshot = parseDocument(source, format);
    const field = snapshot.fields.find(field => field.text === ". Next.");
    assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "" })?.source, "See @sec:one.part Next.");
    assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "X" }), null);
  });
  test(`${format}: locator and braced key stay protected`, () => {
    for (const citation of ["@sec:one.part[p. 2]", "@sec:one.part[p. 2][extra]", "@{sec:one.part}"]) {
      const source = `See ${citation}. Next.`, snapshot = parseDocument(source, format), at = source.indexOf(citation);
      assert.equal(snapshot.fields.some(field => field.from < at + citation.length && field.to > at), false);
      const field = snapshot.fields.find(field => field.text === ". Next.");
      assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "!" })?.source, source.replace(". Next", "! Next"));
    }
  });
}

for (const format of ["markdown", "quarto"]) test(`${format}: email addresses remain ordinary text`, () => {
  const source = "Email person@example.com. Next.", snapshot = parseDocument(source, format);
  assert.equal(markdownCitationEnd(source, source.indexOf("@")), null);
  const field = snapshot.fields.find(field => field.text.includes("person@example.com"));
  assert.ok(field);
  const at = field.text.indexOf("example") + 3;
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at, text: "X" })?.source, source.replace("example", "exaXmple"));
});
