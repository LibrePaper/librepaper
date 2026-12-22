import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const format of ["markdown", "quarto", "latex"]) for (const eol of ["\n", "\r\n"]) {
  test(`${format} inline note literal ownership, EOL ${eol.length}`, () => {
    const body = "Before ^[Plain **Bold** and _soft_, @hiddenkey with `hiddenCode`.] after.";
    const wrap = text => format === "latex" ? `\\begin{markdown}${eol}${text}${eol}\\end{markdown}${eol}${eol}Outside.` : `${text}${eol}${eol}Outside.`;
    const source = wrap(body), snapshot = parseDocument(source, format);
    const owned = word => {
      const field = snapshot.fields.find(field => field.text.includes(word));
      assert.ok(field, word);
      assert.ok(field.extents.some(extent => extent.note === true), `${word}: note extent`);
      assert.equal(source.slice(field.from, field.to), field.text);
      return field;
    };
    for (const [word, marks] of [["Bold", ["strong"]], ["soft", ["em"]], ["Plain", []], ["hiddenCode", ["code"]]]) assert.deepEqual(owned(word).marks, marks);
    assert.equal(snapshot.fields.some(field => field.text.includes("hiddenkey")), false);
    const field = owned("Bold"), plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 4, text: "New*" });
    assert.ok(plan);
    assert.equal(plan.source, source.replace("Bold", "New\\*"));
    for (const change of plan.changes) assert.equal(source.slice(change.from, change.to), change.expected);
    const fresh = parseDocument(plan.source, format), next = fresh.fields.find(field => field.text.includes("New"));
    assert.ok(next);
    assert.deepEqual(next.marks, ["strong"]);
    assert.equal(planEdit(fresh, { kind: "replace", id: next.id, from: 0, to: 3, text: "Fresh" })?.source, plan.source.replace("New", "Fresh"));
    const plain = owned("Plain"), start = plain.text.indexOf("Plain");
    for (const text of ["]", "["]) {
      const bracket = planEdit(snapshot, { kind: "replace", id: plain.id, from: start, to: start + 5, text });
      assert.ok(bracket);
      assert.equal(bracket.source, source.replace("Plain", "\\" + text));
      const fields = parseDocument(bracket.source, format).fields;
      assert.ok(fields.some(field => (field.value ?? field.text).includes(text)));
      assert.equal(fields.some(field => field.text.includes("hiddenkey")), false);
      assert.deepEqual(fields.find(field => field.text === "hiddenCode")?.marks, ["code"]);
    }
    assert.equal(planEdit(snapshot, { kind: "replace", id: plain.id, from: start, to: start + 5, text: "\n\nInjected" }), null);
    const soleSource = wrap("Before ^[Only] after."), sole = parseDocument(soleSource, format), only = sole.fields.find(field => field.text === "Only");
    assert.ok(only);
    assert.equal(planEdit(sole, { kind: "replace", id: only.id, from: 0, to: 4, text: "" }), null);
  });
}
