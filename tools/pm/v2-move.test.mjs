import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planMove } from "../../web/src/lib/prosemirror-v2/model.js";

for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) {
  for (const [name, body, word, targetWord, at, expected] of [
    ["earlier", "one two three.", "two ", "one", 0, "two one three."],
    ["later", "one two three.", "one ", "two", 4, "two one three."],
    ["next paragraph", `one two.${nl}${nl}three four.`, "one ", "three", 6, `two.${nl}${nl}three one four.`],
    ["previous paragraph", `one two.${nl}${nl}three four.`, "three ", "one", 0, `three one two.${nl}${nl}four.`],
  ]) test(`${format}: ${name} literal move (${nl.length})`, () => {
    const snapshot = parseDocument(body, format), start = body.indexOf(word), target = body.indexOf(targetWord) + at;
    const field = snapshot.fields.find(field => field.from <= start && field.to >= start + word.length);
    const destination = snapshot.fields.find(field => field.from <= target && field.to >= target);
    assert.ok(field && destination);
    const op = { id: field.id, from: start - field.from, to: start + word.length - field.from, targetId: destination.id, at: target - destination.from };
    const plan = planMove(snapshot, op);
    assert.ok(plan);
    const changes = [{ from: start, to: start + word.length, expected: word, insert: "" }, { from: target, to: target, expected: "", insert: word }];
    assert.deepEqual(plan.changes.slice().sort((a, b) => a.from - b.from), changes.sort((a, b) => a.from - b.from));
    assert.equal(plan.source, expected);
    assert.equal(plan.caret, expected.indexOf(word) + word.length);
    const fresh = parseDocument(expected, format);
    assert.equal(fresh.fields.map(field => field.text).join(""), expected.replaceAll(nl + nl, ""));
    assert.equal(planMove({ ...snapshot, source: body.replace(word, "Z".repeat(word.length)) }, op), null, "stale native bytes are refused");
    assert.equal(planMove(snapshot, { ...op, targetId: field.id, at: op.from + 1 }), null, "self move is refused");
  });
  test(`${format}: marked, hidden and structural moves stay protected (${nl.length})`, () => {
    const marked = format === "latex" ? "\\textbf{word}" : format === "typst" ? "*word*" : "**word**";
    const comment = format === "latex" ? `% hidden${nl}` : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    for (const source of [`Start ${marked} end.${nl}${nl}Tail.`, `Start ${comment}word end.${nl}${nl}Tail.`, `Start $x$ word.${nl}${nl}Tail.`]) {
      const snapshot = parseDocument(source, format), fields = snapshot.fields, tail = fields.find(field => field.text.includes("Tail"));
      assert.ok(tail);
      assert.equal(planMove(snapshot, { id: fields[0].id, from: 0, to: source.indexOf("end.") >= 0 ? source.indexOf("end.") + 4 - fields[0].from : source.indexOf("word.") + 5 - fields[0].from, targetId: tail.id, at: 0 }), null);
      const styled = fields.find(field => field.marks.length);
      if (styled) assert.equal(planMove(snapshot, { id: styled.id, from: 0, to: styled.text.length, targetId: tail.id, at: 0 }), null);
    }
    if (format !== "latex") {
      const snapshot = parseDocument(`X- item.${nl}${nl}Tail.`, format), [field, tail] = snapshot.fields;
      assert.equal(planMove(snapshot, { id: field.id, from: 0, to: 1, targetId: tail.id, at: tail.text.length }), null, "deletion cannot expose a list marker");
    }
  });
}
