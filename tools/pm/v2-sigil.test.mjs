import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

for (const sigil of ["#", "@"]) {
  test(`Typst escaped ${sigil} stays literal through consecutive typing and reparse`, () => {
    let source = "Start X.", caret = 6;
    for (const text of sigil + "beta") {
      const snapshot = parseDocument(source, "typst"), owner = snapshot.fields.find(field => field.from <= caret && caret <= field.to);
      assert.equal(Boolean(owner), true);
      const local = caret - owner.from, plan = planEdit(snapshot, { kind: "replace", id: owner.id, from: local, to: local, text });
      assert.equal(plan !== null, true);
      source = plan.source; caret = plan.caret;
    }
    assert.equal(source, `Start \\${sigil}betaX.`);
    assert.equal(source.includes(";"), false);
    const fresh = parseDocument(source, "typst"), tail = fresh.fields.find(field => field.text.includes("betaX"));
    const at = tail.text.indexOf("X");
    assert.equal(planEdit(fresh, { kind: "replace", id: tail.id, from: at, to: at + 1, text: "Y" })?.source, `Start \\${sigil}betaY.`);
  });
  test(`Typst real ${sigil} token retains its terminator when following punctuation becomes a word`, () => {
    const source = `Read ${sigil}beta! after.`, snapshot = parseDocument(source, "typst"), owner = snapshot.fields.find(field => field.text.startsWith("!"));
    const separator = sigil === "#" ? ";" : "\\";
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: 0, to: 1, text: "x" })?.source, `Read ${sigil}beta${separator}x after.`);
  });
}
for (const [slashes, separated] of [[1, false], [2, true], [3, false], [4, true]]) {
  test(`Typst sigil escape parity with ${slashes} preceding native slashes`, () => {
    const source = "Read " + "\\".repeat(slashes) + "#beta! after.", snapshot = parseDocument(source, "typst");
    const owner = snapshot.fields.find(field => field.text.includes("!")), at = owner.text.indexOf("!");
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: at, to: at + 1, text: "x" })?.source,
      source.replace("!", (separated ? ";" : "") + "x"));
  });
}
