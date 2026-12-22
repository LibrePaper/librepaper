import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
const build = options => '```{r}\n#| label: lst-output\n' + options + '\n#| echo: true\nprint(head(df))\n```\n\nFollowing.';
function edit(source, word, replacement) {
  const parsed = parseDocument(source, "quarto"), field = parsed.fields.find(field => field.caption && field.text.includes(word));
  assert.ok(field, `missing display prose ${word}`);
  const from = field.text.indexOf(word);
  return planEdit(parsed, { kind: "replace", id: field.id, from, to: from + word.length, text: replacement });
}
for (const key of ["lst-cap", "code-summary"]) for (const nl of ["\n", "\r\n"]) test(`${key}: display prose edits preserve all options and code (${nl.length})`, () => {
  const source = build(`#| lst-label: lst-printed\n#| ${key}: "Printed **output**."`).replaceAll("\n", nl);
  const parsed = parseDocument(source, "quarto");
  assert.equal(parsed.fields.some(field => field.text === "output" && field.marks.includes("strong")), true);
  const first = edit(source, "output", "results");
  assert.equal(first?.source, source.replace("output**", "results**"));
  assert.equal(edit(first.source, "results", "data").source, source.replace("output**", "data**"));
  for (const protectedText of ["lst-output", "lst-printed", "echo: true", "print(head(df))"]) {
    const at = source.indexOf(protectedText);
    assert.ok(at >= 0);
    assert.equal(parsed.fields.some(field => field.from < at + protectedText.length && field.to > at), false);
  }
});
for (const key of ["lst-cap", "code-summary"]) test(`${key}: literal plain, quoted-comment and block forms share scalar guards`, () => {
  const plain = build(`#| ${key}: Some output # retained`);
  assert.equal(edit(plain, "output", "results").source, plain.replace("output #", "results #"));
  const quoted = build(`#| ${key}: 'Some output' # retained`);
  assert.equal(edit(quoted, "output", "author's result").source, quoted.replace("output'", "author''s result'"));
  const block = build(`#| ${key}: |\n#|   First output line.\n#|   Second line.`);
  assert.equal(edit(block, "output", "result").source, block.replace("output line", "result line"));
  const parsed = parseDocument(block, "quarto"), second = parsed.fields.find(field => field.text === "Second line.");
  assert.equal(planEdit(parsed, { kind: "replace", id: second.id, from: 0, to: second.text.length, text: "" }), null);
});
test("IDs, paths, settings, expressions and non-scalar summaries stay protected", () => {
  for (const option of ['#| lst-label: "Secret"', '#| filename: "Secret"', '#| label: Secret', '#| code-fold: Secret',
    '#| unknown-cap: "Secret"', '#| code-summary: ["Secret"]', '#| lst-cap: &a Secret', '#| code-summary: !expr Secret',
    '#| code-summary: *alias', '#| code-summary: true', '#| code-summary: 2024', '#| code-summary:\n#|   - "Secret"']) {
    const parsed = parseDocument(build(option), "quarto");
    assert.equal(parsed.fields.some(field => field.caption), false, option);
  }
  const executable = '```{r, echo=FALSE, fig.cap=paste0("Secret", x)}\nplot(x)\n```';
  assert.equal(parseDocument(executable, "quarto").fields.some(field => field.caption), false);
});
