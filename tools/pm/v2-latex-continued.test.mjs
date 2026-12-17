import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native continued command imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
for (const newline of ["\n", "\r\n"]) {
  for (const native of ["\\unknown{A% inner\nB}", "\\unknown{A% } ignored closer\nB}",
    "\\unknown[choice]{A% inner\nB}", "\\unknown{{A% inner\nB} C}", "\\unknown{A\nB}", "\\unknown*{A% inner\nB}"]) {
    test(`continued unknown inline owner stays protected ${JSON.stringify([newline, native])}`, () => {
      const command = native.replaceAll("\n", newline), source = `Before ${command} after.${newline}${newline}Following.`;
      const snapshot = parseDocument(source, "latex"), start = source.indexOf(command), end = start + command.length;
      assert.equal(snapshot.fields.some(field => field.from < end && field.to > start), false);
      const left = snapshot.fields.find(field => field.text === "Before "), right = snapshot.fields.find(field => field.text === " after.");
      assert.equal(Boolean(left && right), true);
      const first = planEdit(snapshot, { kind: "replace", id: left.id, from: 6, to: 6, text: "X" });
      assert.equal(first?.source, source.replace("Before", "BeforeX"));
      const fresh = parseDocument(first.source, "latex"), after = fresh.fields.find(field => field.text === " after.");
      const second = planEdit(fresh, { kind: "replace", id: after.id, from: 6, to: 6, text: "Y" });
      assert.equal(second?.source, source.replace("Before", "BeforeX").replace("after.", "afterY."));
      const next = parseDocument(second.source, "latex"), following = next.fields.find(field => field.text === "Following.");
      assert.equal(planEdit(next, { kind: "replace", id: following.id, from: 9, to: 9, text: "Z" })?.source,
        second.source.replace("Following.", "FollowingZ."));
    });
  }
}
test("unclosed unknown arguments protect their continuation conservatively", () => {
  const source = "Before \\unknown{A% inner\nB after.\n\nFollowing.";
  const snapshot = parseDocument(source, "latex"), start = source.indexOf("\\unknown");
  assert.equal(snapshot.fields.some(field => field.from >= start && field.text.trim()), false);
  assert.equal(snapshot.fields.some(field => field.text === "Before "), true);
});
test("known text wrappers and single-line unknown objects keep existing behavior", () => {
  const source = "Before \\textbf{Editable} \\unknown{Protected} after.";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text === "Editable" && field.marks.includes("strong")), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("Protected")), false);
  assert.equal(snapshot.fields.some(field => field.text === " after."), true);
});
