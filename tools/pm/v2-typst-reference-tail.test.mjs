import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit, planSpan } from "../../web/src/lib/prosemirror-v2/model.js";

test("Typst escaped reference-tail letter stays editable after reparse", () => {
  const source = "See @fn-sample.", snapshot = parseDocument(source, "typst");
  const period = snapshot.fields.find(field => field.text === ".");
  const plan = planEdit(snapshot, { kind: "replace", id: period.id, from: 0, to: 1, text: "Zebra" });
  assert.equal(plan?.source, String.raw`See @fn-sample\Zebra`);
  const fresh = parseDocument(plan.source, "typst"), escaped = fresh.fields.find(field => field.value === "Z");
  assert.ok(escaped);
  assert.equal(fresh.fields.map(field => field.value ?? field.text).join(""), "See Zebra");
  const tail = fresh.fields.find(field => field.text === "ebra");
  assert.equal(planEdit(fresh, { kind: "replace", id: tail.id, from: 0, to: 1, text: "E" })?.source, String.raw`See @fn-sample\ZEbra`);
  assert.equal(planEdit(fresh, { kind: "replace", id: escaped.id, from: 0, to: 2, text: "" }), null, "deleting escaped Z may not absorb ebra into reference");
  const pieces = [escaped, tail].map(field => ({ id: field.id, from: 0, to: field.text.length }));
  assert.equal(planSpan(fresh, { pieces, text: "" })?.source, "See @fn-sample", "whole tail deletion preserves reference");
});
test("Typst reference-space deletion refuses key absorption", () => {
  const source = "See @key text.", snapshot = parseDocument(source, "typst"), field = snapshot.fields.find(field => field.text === " text.");
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "" }), null);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "  " })?.source, "See @key  text.");
});
