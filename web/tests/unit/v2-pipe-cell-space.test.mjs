import assert from "node:assert/strict";
import test from "node:test";
import { planEdit } from "../../src/lib/compiler-visual/source/model.js";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";

for (const [format, header] of [
  ["quarto", "| Client or service | Role | Trade-off |"],
  ["markdown", "|Client or service|Role|Trade-off|"],
  ["markdown", "Client or service | Trade-off | Role"],
]) {
  test(`${format} keeps a typed space editable in ${header}`, () => {
    const source = `${header}\n|---|---|---|\n`;
    const snapshot = parseDocument(source, format);
    const role = snapshot.fields.find(field => field.text === "Role");
    assert.ok(role);
    const space = planEdit(snapshot, { kind: "replace", id: role.id, from: 4, to: 4, text: " " });
    assert.equal(space?.source, source.replace("Role", "Role "));
    assert.equal(space.caret, role.to + 1);
    const fresh = parseDocument(space.source, format, { caret: space.caret });
    assert.deepEqual(fresh.fields.map(field => field.text), snapshot.fields.map(field => field === role ? "Role " : field.text));
    const typing = fresh.fields.find(field => field.text === "Role ");
    assert.equal(typing.to, space.caret);
    const letter = planEdit(fresh, { kind: "replace", id: typing.id, from: 5, to: 5, text: "X" });
    assert.equal(letter?.source, source.replace("Role", "Role X"));
    const deletion = planEdit(fresh, { kind: "replace", id: typing.id, from: 4, to: 5, text: "" });
    assert.equal(deletion?.source, source);
  });
}
