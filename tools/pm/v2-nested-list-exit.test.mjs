import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const newline of ["\n", "\r\n"]) {
  for (const format of ["latex", "typst"]) {
    test(`${format}: exit final nested item and type before container close (${newline.length})`, () => {
      const lines = format === "latex"
        ? ["\\newtheorem{assumption}{Assumption}", "\\begin{document}", "\\begin{assumption}[Independence]",
          "Suppose $X$ is observed.", "\\begin{enumerate}", "\\item One.", "\\item Two.", "\\end{enumerate}",
          "\\end{assumption}", "Following.", "\\end{document}"]
        : ["#block[", "  *Assumption.* Suppose $X$ is observed.", "  + One.", "  + Two.", "]", "Following."];
      const source = lines.join(newline), snapshot = parseDocument(source, format);
      const field = snapshot.fields.find(item => item.text === "Two.");
      assert.equal(Boolean(field), true);
      const first = planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length });
      assert.equal(first !== null, true, "first Enter creates an owned empty item");
      const split = parseDocument(first.source, format), empty = split.fields.find(item => item.from === first.caret && item.kind === "item");
      assert.equal(empty?.text, "");
      const exit = planEdit(split, { kind: "split", id: empty.id, from: 0 });
      assert.equal(exit !== null, true, "second Enter leaves nested list");
      const expected = format === "latex"
        ? source.replace("\\end{enumerate}" + newline, "\\end{enumerate}" + newline.repeat(2))
        : source.replace("  + Two." + newline, "  + Two." + newline + "  " + newline);
      assert.equal(exit.source, expected);
      for (const change of exit.changes) assert.equal(first.source.slice(change.from, change.to), change.expected);
      const fresh = parseDocument(exit.source, format), prose = fresh.fields.filter(item => item.from === exit.caret && item.to === exit.caret && item.kind === "prose");
      assert.equal(prose.length, 1, "one real empty prose owner at the caret");
      const typed = planEdit(fresh, { kind: "replace", id: prose[0].id, from: 0, to: 0, text: "Next." });
      const expectedTyped = format === "latex"
        ? source.replace("\\end{enumerate}" + newline, "\\end{enumerate}" + newline + "Next." + newline)
        : source.replace("  + Two." + newline, "  + Two." + newline + "  Next." + newline);
      assert.equal(typed?.source, expectedTyped);
      const continued = parseDocument(typed.source, format), next = continued.fields.find(item => item.text.trim() === "Next.");
      assert.equal(Boolean(next), true);
      const follow = planEdit(continued, { kind: "replace", id: next.id, from: next.text.length, to: next.text.length, text: " More." });
      assert.equal(follow?.source, expectedTyped.replace("Next.", "Next. More."));
    });
  }
}

test("nested exit refuses hidden trailing bytes and middle items", () => {
  for (const source of ["#block[\n  + One.\n  + \n  + Three.\n]", "#block[\n  + One.\n  + \n// keep\n]"]) {
    const snapshot = parseDocument(source, "typst"), empty = snapshot.fields.find(item => item.kind === "item" && item.text === "");
    assert.equal(Boolean(empty), true);
    assert.equal(planEdit(snapshot, { kind: "split", id: empty.id, from: 0 }) === null, true);
  }
});
