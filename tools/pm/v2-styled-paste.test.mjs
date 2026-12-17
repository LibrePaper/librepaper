import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native styled paste imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
const { planStyledPaste } = await import("../../web/src/lib/prosemirror-v2/clipboard.js");
const specs = {
  latex: { strong: ["\\textbf{", "}"], em: ["\\emph{", "}"], special: "%" },
  typst: { strong: ["*", "*"], em: ["_", "_"], special: "#" },
  markdown: { strong: ["**", "**"], em: ["*", "*"], special: "*" },
  quarto: { strong: ["**", "**"], em: ["*", "*"], special: "*" },
};
function sourceFor(format, cell) {
  if (!cell) return "Before Target after.\n\nBefore Target after.\n\nFollowing.";
  if (format === "latex") return "\\begin{tabular}{ll}\nTarget & Target \\\\\nOther & Value \\\\\n\\end{tabular}";
  if (format === "typst") return "#table(columns: 2, [Target], [Target], [Other], [Value])";
  return "|Target|Target|\n|---|---|\n|Other|Value|";
}
for (const [format, spec] of Object.entries(specs)) {
  for (const cell of [false, true]) test(`${format}: external styled runs preserve exact local ${cell ? "cell" : "prose"} bytes`, () => {
    const source = sourceFor(format, cell), snapshot = parseDocument(source, format), target = source.lastIndexOf("Target");
    const field = snapshot.fields.find(item => item.from <= target && item.to >= target + 6);
    assert.equal(Boolean(field), true);
    const runs = [{ text: "B" + spec.special, marks: ["strong"] }, { text: " and ", marks: [] }, { text: "soft", marks: ["em"] }];
    const native = spec.strong[0] + "B\\" + spec.special + spec.strong[1] + " and " + spec.em[0] + "soft" + spec.em[1];
    const plan = planStyledPaste(snapshot, field, target - field.from, target + 6 - field.from, runs);
    const expected = source.slice(0, target) + native + source.slice(target + 6);
    assert.equal(plan?.source, expected);
    assert.equal(plan?.changes.length, 1);
    assert.equal(plan.changes[0].expected, "Target");
    assert.equal(plan.changes[0].from, target);
    assert.equal(plan.caret, target + native.length);
    const fresh = parseDocument(expected, format), strong = fresh.fields.filter(item => item.from >= target && item.to <= plan.caret && item.marks.includes("strong"));
    assert.equal(strong.map(item => item.value ?? item.text).join(""), "B" + spec.special);
    assert.equal(fresh.fields.some(item => item.text === "soft" && item.marks.includes("em")), true);
    const next = fresh.fields.find(item => item.text.includes(cell ? "Other" : "Following"));
    const at = next.text.indexOf(cell ? "Other" : "Following") + (cell ? 5 : 9);
    assert.equal(planEdit(fresh, { kind: "replace", id: next.id, from: at, to: at, text: "X" })?.source,
      expected.replace(cell ? "Other" : "Following", cell ? "OtherX" : "FollowingX"));
    assert.equal(planStyledPaste({ ...snapshot, source: source.replace("Target", "Changed") }, field,
      target - field.from, target + 6 - field.from, runs) === null, true);
  });
  test(`${format}: equal adjacent runs share one safe native wrapper`, () => {
    const snapshot = parseDocument("Before Target after.", format), field = snapshot.fields[0];
    const plan = planStyledPaste(snapshot, field, 7, 13, [{ text: "Bo", marks: ["strong"] }, { text: "ld", marks: ["strong"] }]);
    assert.equal(plan?.source, `Before ${spec.strong[0]}Bold${spec.strong[1]} after.`);
  });
}
test("styled paste refuses invalid runs, grapheme splits and restricted native fields", () => {
  const snapshot = parseDocument("Before Target after.", "markdown"), field = snapshot.fields[0];
  for (const runs of [[], [{ text: "x\ny", marks: [] }], [{ text: "x", marks: ["code"] }],
    [{ text: "e", marks: ["strong"] }, { text: "\u0301", marks: [] }], [{ text: " spaced ", marks: ["em"] }]]) {
    assert.equal(planStyledPaste(snapshot, field, 7, 13, runs) === null, true);
  }
  for (const source of ["Before **Target** after.", "Before [Target](https://example.test) after.",
    "| Target |\n| --- |\n| Value |", "---\ntitle: Target\n---"]) {
    const parsed = parseDocument(source, "markdown"), target = parsed.fields.find(item => item.text === "Target");
    assert.equal(Boolean(target), true);
    if (source.startsWith("|")) continue; // Ordinary literal cells are covered by the positive contract.
    assert.equal(planStyledPaste(parsed, target, 0, 6, [{ text: "New", marks: ["strong"] }]) === null, true);
  }
});

for (const [format, spec] of Object.entries(specs)) for (const newline of ["\n", "\r\n"]) {
  test(`${format}: several ordinary styled paragraphs share one guarded native replacement (${newline.length})`, () => {
    const source = sourceFor(format, false).replaceAll("\n", newline), snapshot = parseDocument(source, format), target = source.lastIndexOf("Target");
    const field = snapshot.fields.find(item => item.from <= target && item.to >= target + 6);
    const runs = [{ text: "Bold", marks: ["strong"] }, { text: " first.", marks: [] }, { text: "\n\n", marks: [] },
      { text: "Second ", marks: [] }, { text: "soft", marks: ["em"] }, { text: " paragraph.", marks: [] }, { text: "\n\n", marks: [] },
      { text: "Both", marks: ["strong", "em"] }];
    const nested = spec.strong[0] === "**" ? ["_", "_"] : spec.em;
    const native = spec.strong[0] + "Bold" + spec.strong[1] + " first." + newline.repeat(2) + "Second " + spec.em[0] + "soft" + spec.em[1] + " paragraph." + newline.repeat(2) +
      spec.strong[0] + nested[0] + "Both" + nested[1] + spec.strong[1];
    const plan = planStyledPaste(snapshot, field, target - field.from, target + 6 - field.from, runs);
    const expected = source.slice(0, target) + native + source.slice(target + 6);
    assert.equal(plan?.source, expected);
    assert.deepEqual(plan.changes, [{ from: target, to: target + 6, expected: "Target", insert: native }]);
    assert.equal(plan.caret, target + native.length);
    const fresh = parseDocument(plan.source, format), soft = fresh.fields.find(item => item.text === "soft");
    assert.deepEqual(soft.marks, ["em"]);
    const edited = planEdit(fresh, { kind: "replace", id: soft.id, from: 0, to: 4, text: "gentle" });
    assert.equal(edited?.source, expected.replace(spec.em[0] + "soft", spec.em[0] + "gentle"));
    const next = parseDocument(edited.source, format), following = next.fields.find(item => item.text.includes("Following")), at = following.text.indexOf("Following") + 9;
    assert.equal(planEdit(next, { kind: "replace", id: following.id, from: at, to: at, text: "X" })?.source, edited.source.replace("Following", "FollowingX"));
  });
}
test("styled paragraph paste in direct LaTeX document body preserves preamble and document delimiters", () => {
  const source = "\\documentclass{article}\n\\begin{document}\nBefore Target after.\n\nFollowing.\n\\end{document}";
  const parsed = parseDocument(source, "latex"), field = parsed.fields.find(item => item.text.includes("Target")), at = field.text.indexOf("Target");
  const plan = planStyledPaste(parsed, field, at, at + 6, [{ text: "First", marks: ["strong"] }, { text: "\n\n", marks: [] }, { text: "Second", marks: ["em"] }]);
  assert.equal(plan?.source, source.replace("Target", "\\textbf{First}\n\n\\emph{Second}"));
});
test("paragraph boundaries cannot be embedded in marked runs or pasted into table cells", () => {
  for (const format of Object.keys(specs)) {
    const parsed = parseDocument(sourceFor(format, true), format), field = parsed.fields.find(item => item.text === "Target");
    assert.ok(field);
    assert.equal(planStyledPaste(parsed, field, 0, 6, [{ text: "A", marks: ["strong"] }, { text: "\n\n", marks: [] }, { text: "B", marks: ["em"] }]), null);
    const plain = parseDocument("Target", format);
    assert.equal(planStyledPaste(plain, plain.fields[0], 0, 6, [{ text: "A\n\nB", marks: ["strong"] }]), null);
  }
});
