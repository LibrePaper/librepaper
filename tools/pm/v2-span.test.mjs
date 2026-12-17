import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planSpan } from "../../web/src/lib/prosemirror-v2/model.js";

const syntax = {
  latex: { escape: String.raw`\%`, replacement: String.raw`6\%`, marks: [String.raw`\textbf{\emph{`, "}}"] },
  typst: { escape: String.raw`\#`, replacement: String.raw`6\#`, marks: ["*_", "_*"] },
  markdown: { escape: String.raw`\*`, replacement: String.raw`6\*`, marks: ["**_", "_**"] },
  quarto: { escape: String.raw`\*`, replacement: String.raw`6\*`, marks: ["**_", "_**"] },
};
function pieces(snapshot, from, to) {
  return snapshot.fields.filter(field => field.from < to && field.to > from).map(field => ({
    id: field.id, from: Math.max(from, field.from) - field.from, to: Math.min(to, field.to) - field.from,
  }));
}
for (const [format, spelling] of Object.entries(syntax)) {
  for (const nested of [false, true]) {
    test(`${format}: contiguous native escape span ${nested ? "inside identical nested wrappers" : "in plain prose"}`, () => {
      const native = `a 5${spelling.escape} value`, [open, close] = nested ? spelling.marks : ["", ""];
      const source = `Before ${open}${native}${close} after.\n\nTail stays.`;
      const snapshot = parseDocument(source, format), from = source.indexOf(native), to = from + native.length;
      const selected = pieces(snapshot, from, to);
      assert.equal(selected.length >= 3, true, "selection crosses actual literal/escape/literal fields");
      const text = "6" + spelling.escape.slice(-1);
      const plan = planSpan(snapshot, { pieces: selected, text });
      assert.equal(Boolean(plan), true);
      assert.equal(JSON.stringify(plan.changes), JSON.stringify([{ from, to, expected: native, insert: spelling.replacement }]));
      const expected = source.slice(0, from) + spelling.replacement + source.slice(to);
      assert.equal(plan.source, expected);
      const fresh = parseDocument(expected, format), nextTo = from + spelling.replacement.length;
      const follow = planSpan(fresh, { pieces: pieces(fresh, from, nextTo), text: "7" + spelling.escape.slice(-1) });
      assert.equal(Boolean(follow), true);
      assert.equal(follow.source, source.slice(0, from) + spelling.replacement.replace("6", "7") + source.slice(to));
      const cut = planSpan(snapshot, { pieces: selected, text: "" });
      assert.equal(Boolean(cut), true);
      const cutFrom = nested ? from - open.length : from, cutTo = nested ? to + close.length : to;
      assert.equal(JSON.stringify(cut.changes), JSON.stringify([{ from: cutFrom, to: cutTo, expected: source.slice(cutFrom, cutTo), insert: "" }]));
      assert.equal(cut.source, source.slice(0, cutFrom) + source.slice(cutTo));
      assert.equal(snapshot.source, source, "planning never mutates its original snapshot");
    });
  }
  for (const mark of ["strong", "em"]) {
    const open = format === "latex" ? `\\${mark === "strong" ? "textbf" : "emph"}{`
      : mark === "strong" ? format === "typst" ? "*" : "**" : "_";
    const close = format === "latex" ? "}" : open, wrap = text => open + text + close;
    test(`${format}: plain Alpha plus complete ${mark} Beta replaces exactly`, () => {
      const source = `Alpha ${wrap("Beta")}`, snapshot = parseDocument(source, format);
      const plan = planSpan(snapshot, { pieces: pieces(snapshot, 0, source.indexOf("Beta") + 4), text: "Changed" });
      assert.deepEqual(plan?.changes, [{ from: 0, to: source.length, expected: source, insert: "Changed" }]);
      assert.equal(plan?.source, "Changed");
      assert.equal(plan?.caret, 7);
    });
    for (const edge of ["left", "right", "middle"]) for (const text of ["Changed", ""]) test(`${format}: complete ${mark} at ${edge} of mixed span ${text ? "replaces" : "deletes"}`, () => {
      const styled = wrap("Beta"), source = `Before Alpha ${styled} Gamma after.\n\nTail stays.`;
      const snapshot = parseDocument(source, format), body = source.indexOf("Beta");
      const from = edge === "left" ? body : source.indexOf("Alpha"), to = edge === "right" ? body + 4 : source.indexOf("Gamma") + 5;
      const nativeFrom = edge === "left" ? source.indexOf(styled) : from, nativeTo = edge === "right" ? source.indexOf(styled) + styled.length : to;
      const plan = planSpan(snapshot, { pieces: pieces(snapshot, from, to), text });
      assert.deepEqual(plan?.changes, [{ from: nativeFrom, to: nativeTo, expected: source.slice(nativeFrom, nativeTo), insert: text }]);
      const expected = source.slice(0, nativeFrom) + text + source.slice(nativeTo);
      assert.equal(plan?.source, expected);
      assert.equal(plan?.caret, nativeFrom + text.length);
      const fresh = parseDocument(expected, format);
      assert.equal(fresh.fields.map(field => field.value ?? field.text).join(""), expected.replaceAll("\n\n", ""));
      assert.equal(fresh.fields.every(field => field.marks.length === 0), true);
    });
    test(`${format}: partial or interrupted ${mark} spans stay protected`, () => {
      const source = `Alpha ${wrap("Beta")} Gamma`, snapshot = parseDocument(source, format), body = source.indexOf("Beta");
      for (const [from, to] of [[body + 1, source.length], [0, body + 3]])
        assert.equal(planSpan(snapshot, { pieces: pieces(snapshot, from, to), text: "Changed" }), null);
      const atom = format === "latex" ? String.raw`\unknown{kept}` : "$x$";
      for (const inner of [`Beta ${atom} Tail`, `Beta ${spelling.escape} Tail`]) {
        const native = `Alpha ${wrap(inner)} Gamma`, parsed = parseDocument(native, format), selected = pieces(parsed, 0, native.length);
        const proposal = inner.includes(atom) ? selected : selected.filter(piece => parsed.fields.find(field => field.id === piece.id).value == null);
        assert.equal(planSpan(parsed, { pieces: proposal, text: "Changed" }), null, "opaque or skipped inner ownership is refused");
      }
    });
  }
  test(`${format}: spans refuse hidden source, atoms and structural owners`, () => {
    const comment = format === "latex" ? "% hidden\n" : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    const atom = format === "latex" ? String.raw`\unknown{kept}` : "`kept`";
    for (const source of [`Alpha ${comment}Beta`, `Alpha ${atom} Beta`, `Alpha\n\nBeta`]) {
      const snapshot = parseDocument(source, format);
      const from = source.indexOf("Alpha"), to = source.indexOf("Beta") + 4;
      assert.equal(planSpan(snapshot, { pieces: pieces(snapshot, from, to), text: "Changed" }), null);
    }
    const native = `a 5${spelling.escape} value`, snapshot = parseDocument(native, format);
    const selected = pieces(snapshot, 0, native.length);
    assert.equal(planSpan({ ...snapshot, source: native.replace("value", "other") }, { pieces: selected, text: "Changed" }), null, "same-length stale snapshot is rejected");
    assert.equal(planSpan(snapshot, { pieces: [...selected].reverse(), text: "Changed" }), null);
    const splitEscape = selected.map(piece => ({ ...piece }));
    splitEscape[1].to--;
    assert.equal(planSpan(snapshot, { pieces: splitEscape, text: "Changed" }), null);
    assert.equal(planSpan(snapshot, { pieces: selected, text: "New\nparagraph" }), null);
  });
}
test("metadata is not flattened into an ordinary literal span", () => {
  const source = '#show: paper.with(abstract: [A \\# B])\n\nBody.';
  const snapshot = parseDocument(source, "typst"), from = source.indexOf("A "), to = source.indexOf(" B") + 2;
  assert.equal(planSpan(snapshot, { pieces: pieces(snapshot, from, to), text: "New" }), null);
});

for (const newline of ["\n", "\r\n"]) test(`latex: mixed span edits preserve actual document wrapping (${newline.length})`, () => {
  const preamble = ["\\documentclass{article}", "% Preamble stays.", "\\begin{document}"].join(newline) + newline;
  for (const [body, from, to] of [
    [String.raw`Alpha \textbf{Beta} Gamma`, 0, 6 + String.raw`\textbf{Beta}`.length],
    [String.raw`Alpha \emph{Beta} Gamma`, 6, String.raw`Alpha \emph{Beta} Gamma`.length],
    [String.raw`a \textbf{b} c`, 0, String.raw`a \textbf{b} c`.length],
  ]) for (const text of ["Changed", ""]) {
    const source = preamble + body + newline.repeat(2) + "Following." + newline + "\\end{document}" + newline;
    const snapshot = parseDocument(source, "latex"), start = preamble.length + from, end = preamble.length + to;
    const selected = pieces(snapshot, start, end), plan = planSpan(snapshot, { pieces: selected, text });
    const expected = source.slice(0, start) + text + source.slice(end);
    assert.equal(plan?.source, expected);
    assert.equal(JSON.stringify(plan?.changes), JSON.stringify([{ from: start, to: end, expected: source.slice(start, end), insert: text }]));
    const fresh = parseDocument(expected, "latex");
    assert.equal(fresh.blocks.some(block => block.documentBody === true), true);
    assert.equal(fresh.fields.some(field => field.text === "Following."), true);
  }
});
