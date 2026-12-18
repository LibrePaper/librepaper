import assert from "node:assert/strict";
import test from "node:test";
import { planHeading } from "../../src/lib/prosemirror-v2/headings.js";
import { planList } from "../../src/lib/prosemirror-v2/lists.js";
import { planEdit } from "../../src/lib/prosemirror-v2/model.js";
import { parseDocument } from "../../src/lib/prosemirror-v2/parse.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";

await loadOrgSyntaxForTests();

function edit(source, text, op) {
  const snapshot = parseDocument(source, "org");
  const field = snapshot.fields.find(field => field.text === text);
  assert.ok(field, `Missing editable field: ${text}`);
  return planEdit(snapshot, { id: field.id, ...op });
}

test("Org replacement keeps surrounding native syntax and emits an exact guarded patch", () => {
  const source = "* Heading\n\nBefore *bold* and /italic/.\n";
  const plan = edit(source, "bold", { kind: "replace", from: 0, to: 1, text: "g" });
  const start = source.indexOf("bold");
  assert.deepEqual(plan?.changes, [{ from: start, to: start + 1, expected: "b", insert: "g" }]);
  assert.equal(plan?.source, source.replace("bold", "gold"));
});

test("Org mark operations insert and remove native delimiters", () => {
  assert.equal(edit("bold", "bold", { kind: "mark", mark: "strong", from: 0, to: 4 })?.source, "*bold*");
  assert.equal(edit("tilt", "tilt", { kind: "mark", mark: "em", from: 0, to: 4 })?.source, "/tilt/");
  assert.equal(edit("/tilt/", "tilt", { kind: "mark", mark: "em", from: 0, to: 4 })?.source, "tilt");
  assert.equal(edit("tilt", "tilt", { kind: "mark", mark: "subscript", from: 0, to: 4 }), null);
});

test("Org edits reject text that would consume ownership as block or inline syntax", () => {
  assert.equal(edit("Heading", "Heading", { kind: "replace", from: 0, to: 0, text: "* " }), null);
  assert.equal(edit("plain", "plain", { kind: "replace", from: 0, to: 5, text: "=code=" }), null);
  assert.equal(edit("plain", "plain", { kind: "replace", from: 0, to: 5, text: "path/to-file" })?.source, "path/to-file");
});

test("Org splits preserve paragraph structure and list markers", () => {
  assert.equal(edit("LeftRight", "LeftRight", { kind: "split", from: 4 })?.source, "Left\n\nRight");
  assert.equal(edit("- LeftRight\n", "LeftRight", { kind: "split", from: 4 })?.source, "- Left\n- Right\n");
});

test("Org heading and list commands preserve the body", () => {
  const source = "Body\n", selection = { anchor: 1, head: 3 };
  const snapshot = parseDocument(source, "org");
  const heading = planHeading(snapshot, selection, 2);
  assert.equal(heading?.source, "** Body\n");
  assert.equal(planHeading(parseDocument(heading.source, "org"), heading.caret, 0)?.source, source);
  const list = planList(snapshot, selection, "bullet");
  assert.equal(list?.source, "- Body\n");
  assert.equal(planList(parseDocument(list.source, "org"), list.caret, "bullet")?.source, source);
});
