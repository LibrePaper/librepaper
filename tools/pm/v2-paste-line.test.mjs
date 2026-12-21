import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { pasteText } from "../../web/tests/fixtures/legacy-visual/clipboard.js";

const examples = {
  latex: {
    cell: String.raw`\begin{tabular}{ll}Target & Other \\ \end{tabular}`,
    item: "\\begin{itemize}\n\\item Target\n\\end{itemize}",
    heading: String.raw`\section{Target}`,
    caption: "\\begin{figure}\n\\includegraphics{plot.png}\n\\caption{Target}\n\\end{figure}",
  },
  typst: {
    cell: "#table(columns: 2, [Target], [Other])",
    item: "- Target\n- Other",
    heading: "= Target",
    caption: '#figure(image("plot.png"), caption: [Target])',
  },
  markdown: { cell: "| Target | Other |\n| --- | --- |", item: "- Target\n- Other", heading: "# Target", caption: "![Target](plot.png)" },
  quarto: { cell: "| Target | Other |\n| --- | --- |", item: "- Target\n- Other", heading: "# Target", caption: "![Target](plot.png)" },
};
function target(source, format) {
  const snapshot = parseDocument(source, format), field = snapshot.fields.find(field => field.text.includes("Target"));
  assert.ok(field, `${format}: Target is a literal field`);
  return { snapshot, field, at: field.text.indexOf("Target") };
}
for (const [format, kinds] of Object.entries(examples)) for (const [kind, body] of Object.entries(kinds)) for (const nl of ["\n", "\r\n"]) {
  test(`${format} ${kind}: multiline paste joins trimmed nonblank lines (${nl.length})`, () => {
    const source = `${body}\n\nFollowing.`.replaceAll("\n", nl), { snapshot, field, at } = target(source, format);
    const text = pasteText(snapshot, field, " one\r\n two \n\n three ");
    assert.equal(text, "one two three");
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at + 6, text });
    assert.equal(plan?.source, source.replace("Target", "one two three"));
    assert.equal(plan.changes[0].expected, "Target");
    assert.equal(plan.changes[0].from, source.indexOf("Target"));
    const saved = parseDocument(plan.source, format), following = saved.fields.find(field => field.text === "Following.");
    assert.ok(following);
    assert.equal(planEdit(saved, { kind: "replace", id: following.id, from: 9, to: 9, text: "X" })?.source, plan.source.replace("Following", "FollowingX"));
  });
  test(`${format} ${kind}: joined paste still uses exact native escaping (${nl.length})`, () => {
    const source = `${body}\n\nFollowing.`.replaceAll("\n", nl), { snapshot, field, at } = target(source, format);
    const text = pasteText(snapshot, field, "5%\na_b");
    assert.equal(text, "5% a_b");
    const expected = format === "latex" ? String.raw`5\% a\_b` : String.raw`5% a\_b`;
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at + 6, text });
    assert.equal(plan?.source, source.replace("Target", expected));
    const fresh = parseDocument(plan.source, format);
    assert.ok(fresh.fields.some(field => field.value === "_"));
    assert.equal(fresh.source, plan.source);
  });
}
test("scalar YAML, optional labels, Typst strings and code-cell captions keep multiline text unchanged", () => {
  const raw = "one\r\n two\n\nthree ";
  for (const [format, source, flag] of [
    ["quarto", '---\ntitle: "Target"\n---\n\nFollowing.', "yaml"],
    ["latex", "\\begin{description}\n\\item[Target] Body.\n\\end{description}", "option"],
    ["typst", '#text("Target")', "codec"],
    ["quarto", '```{r}\n#| fig-cap: "Target"\nplot(x)\n```', "caption"],
  ]) {
    const { snapshot, field, at } = target(source, format);
    assert.ok(field[flag]);
    assert.equal(pasteText(snapshot, field, raw), raw);
    assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at + 6, text: raw }), null);
    assert.equal(snapshot.source, source);
  }
});
for (const format of Object.keys(examples)) test(`${format}: top-level prose preserves its existing multiline paste`, () => {
  const source = "Before Target after.\n\nFollowing.", { snapshot, field, at } = target(source, format), raw = "one\n\ntwo";
  assert.equal(pasteText(snapshot, field, raw), raw);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at + 6, text: raw })?.source, source.replace("Target", raw));
});
test("code-cell program source does not supply a field for line normalization", () => {
  const source = '```{python}\nTarget = "code"\n```', snapshot = parseDocument(source, "quarto"), field = snapshot.fields.find(field => field.text.includes("Target"));
  assert.equal(field, undefined);
  assert.equal(pasteText(snapshot, field, "one\ntwo"), "one\ntwo");
  assert.equal(snapshot.source, source);
});
