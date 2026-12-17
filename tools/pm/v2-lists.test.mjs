import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planList } from "../../web/src/lib/prosemirror-v2/lists.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const kind of ["bullet", "ordered"]) {
    for (const newline of ["\n", "\r\n"]) {
      test(`${format}/${kind}: native list envelopes preserve inline spelling ${JSON.stringify(newline)}`, () => {
        const style = format === "latex" ? "\\textbf{Same}" : format === "typst" ? "#strong[Same]" : "**Same**";
        const body = `First ${style} $x+1$ after.`, source = `${body}${newline}${newline}Second.${newline}${newline}Outside.`;
        const end = source.indexOf("Second.") + 7;
        const snapshot = parseDocument(source, format), selection = { anchor: end, head: 0 };
        const plan = planList(snapshot, selection, kind);
        const marker = format === "latex" ? "\\item " : kind === "bullet" ? "- " : format === "typst" ? "+ " : "1. ";
        const second = format === "markdown" || format === "quarto" ? kind === "ordered" ? "2. " : marker : marker;
        const environment = kind === "bullet" ? "itemize" : "enumerate";
        const expected = (format === "latex" ? `\\begin{${environment}}${newline}` : "") + marker + body + newline + newline + second + "Second." +
          (format === "latex" ? `${newline}\\end{${environment}}` : "") + newline + newline + "Outside.";
        assert.equal(plan?.source, expected);
        assert.equal(plan.caret.anchor, expected.indexOf("Second.") + 7);
        assert.equal(plan.caret.head, expected.indexOf("First"));
        let written = source;
        for (const change of [...plan.changes].reverse()) {
          assert.equal(written.slice(change.from, change.to), change.expected);
          written = written.slice(0, change.from) + change.insert + written.slice(change.to);
        }
        assert.equal(written, expected);
        const fresh = parseDocument(expected, format), target = fresh.fields.find(field => field.text.includes("Second."));
        assert.equal(target?.kind, "item");
        const at = target.text.indexOf("Second");
        assert.equal(planEdit(fresh, { kind: "replace", id: target.id, from: at + 6, to: at + 6, text: "X" })?.source, expected.replace("Second", "SecondX"));
      });
    }
  }
  test(`${format}: unsafe or existing structural selections decline`, () => {
    const comment = format === "latex" ? "% hidden\n" : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    for (const source of [`Before ${comment}after.`, "First.\ncontinued.", format === "latex" ? "\\begin{itemize}\n\\item Existing.\n\\end{itemize}" : "- Existing."]) {
      const snapshot = parseDocument(source, format);
      assert.equal(planList(snapshot, { anchor: 0, head: source.length }, "bullet") === null, true);
    }
  });
}

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: EOF caret lists the last paragraph without moving outside its body`, () => {
    const source = "Earlier.\n\nFinal.", snapshot = parseDocument(source, format);
    const plan = planList(snapshot, { anchor: source.length, head: source.length }, "bullet");
    const expected = format === "latex" ? "Earlier.\n\n\\begin{itemize}\n\\item Final.\n\\end{itemize}" : "Earlier.\n\n- Final.";
    assert.equal(plan?.source, expected);
    assert.equal(plan?.caret.head, expected.indexOf("Final.") + 6);
  });
  test(`${format}: a caret in either half of soft-wrapped prose cannot convert just one half`, () => {
    const source = "First half.\nSecond half.", snapshot = parseDocument(source, format);
    for (const offset of [3, source.indexOf("Second") + 3]) {
      assert.equal(planList(snapshot, { anchor: offset, head: offset }, "bullet") === null, true);
    }
  });
}
test("latex: ordinary bracket-leading prose cannot become an optional item label", () => {
  const source = "[Visible words] remain prose.", snapshot = parseDocument(source, "latex");
  for (const kind of ["bullet", "ordered"]) {
    assert.equal(planList(snapshot, { anchor: 4, head: 4 }, kind) === null, true);
  }
});
