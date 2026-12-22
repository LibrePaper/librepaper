import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/compiler-visual/source/parse.js");
const { planList } = await import("../../web/src/lib/compiler-visual/source/lists.js");
const { planEdit } = await import("../../web/src/lib/compiler-visual/source/model.js");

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
        const expected = (format === "latex" ? `\\begin{${environment}}${newline}` : "") + marker + body + newline + (format === "latex" ? newline : "") + second + "Second." +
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
    for (const source of [`Before ${comment}after.`, "First.\ncontinued.",
      format === "latex" ? "\\begin{itemize}\n\\item Existing.\n\\end{itemize}" : "- Existing.", format === "latex" ? "\\begin{itemize}\n\\item Parent.\n\\begin{itemize}\n\\item Nested.\n\\end{itemize}\n\\end{itemize}" : "- Parent.\n  - Nested."]) {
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

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const kind of ["bullet", "ordered"]) for (const newline of ["\n", "\r\n"]) {
    test(`${format}/${kind}: toggling native lists restores prose and selection (${newline.length})`, () => {
      const bold = format === "latex" ? "\\textbf{Same}" : format === "typst" ? "#strong[Same]" : "**Same**";
      const italic = format === "latex" ? "\\emph{Other}" : format === "typst" ? "_Other_" : "*Other*";
      for (const shape of ["caret", "full", "inside"]) for (const reversed of [false, true]) {
        const several = shape !== "caret";
        const body = `First ${bold} after.` + (several ? newline.repeat(2) + `Second ${italic} text.` : "");
        const source = "Earlier." + newline.repeat(2) + body + newline.repeat(2) + "Outside.";
        const from = source.indexOf("First") + (shape === "full" ? 0 : 2);
        const to = shape === "inside" ? source.indexOf("Second") + 3 : several ? source.indexOf("Outside.") - newline.length * 2 : from;
        const selection = reversed ? { anchor: to, head: from } : { anchor: from, head: to };
        const wrapped = planList(parseDocument(source, format), selection, kind);
        assert.equal(wrapped !== null, true);
        const unwrapped = planList(parseDocument(wrapped.source, format), wrapped.caret, kind);
        assert.equal(unwrapped?.source, source, "same command restores exact inline spelling and separators");
        assert.deepEqual(unwrapped?.caret, selection, "native selection direction and offsets round-trip");
        let written = wrapped.source;
        for (const change of [...unwrapped.changes].reverse()) {
          assert.equal(written.slice(change.from, change.to), change.expected);
          assert.ok(change.insert === "" || change.insert === newline, "unwrap only restores paragraph separators");
          assert.equal(/First|Second|Same|Other|Earlier|Outside/.test(change.expected), false, "retained prose is outside every splice");
          written = written.slice(0, change.from) + change.insert + written.slice(change.to);
        }
        assert.equal(written, source);
      }
    });
    test(`${format}/${kind}: partial multi-item selection cannot toggle the list (${newline.length})`, () => {
      const source = `First.${newline.repeat(2)}Second.`, wrapped = planList(parseDocument(source, format), { anchor: 0, head: source.length }, kind);
      assert.equal(wrapped !== null, true);
      const from = wrapped.source.indexOf("First"), to = from + "First.".length;
      for (const selection of [{ anchor: from, head: to }, { anchor: to, head: from }])
        assert.equal(planList(parseDocument(wrapped.source, format), selection, kind) === null, true);
    });
  }
}

for (const format of ["markdown", "quarto", "typst"]) {
  for (const kind of ["bullet", "ordered"]) {
    test(format + "/" + kind + ": toolbar joins adjacent entries without extra blank lines", () => {
      const marker = n => kind === "bullet" ? "- " : format === "typst" ? "+ " : n + ". ";
      const apply = (source, word) => {
        const at = source.indexOf(word) + 1;
        return planList(parseDocument(source, format), { anchor: at, head: at }, kind);
      };
      const start = "Before\n\nOne\n\nTwo\n\nThree\n\nAfter";
      const first = apply(start, "One"), second = apply(first.source, "Two"), third = apply(second.source, "Three");
      assert.equal(third.source, "Before\n\n" + marker(1) + "One\n" + marker(2) + "Two\n" + marker(3) + "Three\n\nAfter");
      assert.equal(third.caret.anchor, third.source.indexOf("Three") + 1);
      const between = apply(marker(1) + "One\n\nTwo\n\n" + marker(3) + "Three", "Two");
      assert.equal(between.source, marker(1) + "One\n" + marker(2) + "Two\n" + marker(3) + "Three");
    });
  }
}
