import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const cell = options => '```{r}\n#| echo: false\n' + options + '\nggplot(data) + geom_point()\n```\n\nFollowing paragraph.';
const fields = source => parseDocument(source, "quarto").fields.filter(field => field.yaml);
function edit(source, word, text) {
  const parsed = parseDocument(source, "quarto"), field = parsed.fields.find(field => field.yaml && field.text.includes(word));
  assert.ok(field, `missing alt literal ${word}`);
  const from = field.text.indexOf(word);
  return planEdit(parsed, { kind: "replace", id: field.id, from, to: from + word.length, text });
}
for (const newline of ["\n", "\r\n"]) test(`fig-alt block lines retain prefixes and literal punctuation (${newline.length})`, () => {
  const source = cell('#| fig-alt: |\n#|   A scatterplot of body mass vs. flipper length, with a\n#|   best fit line of the relationship.\n#| fig-width: 5').replaceAll("\n", newline);
  assert.deepEqual(fields(source).map(field => field.text), ["A scatterplot of body mass vs. flipper length, with a", "best fit line of the relationship."]);
  const first = edit(source, "best fit", '"fitted": blue # line');
  assert.equal(first.source, source.replace("best fit", '"fitted": blue # line'));
  assert.equal(edit(first.source, "blue", "red").source, first.source.replace("blue", "red"));
  assert.equal(edit(source, "best fit line of the relationship.", ""), null);
  const parsed = parseDocument(first.source, "quarto"), field = parsed.fields.find(field => field.text === "Following paragraph.");
  assert.ok(field);
  const follow = planEdit(parsed, { kind: "replace", id: field.id, from: 9, to: 9, text: "X" });
  assert.equal(follow.source, first.source.replace("Following", "FollowingX"));
});
for (const newline of ["\n", "\r\n"]) test(`fig-alt list and wrapped continuation have separate literal owners (${newline.length})`, () => {
  const source = cell('#| fig-alt:\n#|   - A bar chart with a single value, "no".\n#|   - The same bar chart with two values on\n#|     the x-axis, "yes" and "no".\n#| warning: false').replaceAll("\n", newline);
  assert.deepEqual(fields(source).map(field => field.text), ['A bar chart with a single value, "no".', "The same bar chart with two values on", 'the x-axis, "yes" and "no".']);
  const first = edit(source, "single", "one");
  assert.equal(first.source, source.replace("single", "one"));
  const next = edit(first.source, "x-axis", "horizontal axis");
  assert.equal(next.source, first.source.replace("x-axis", "horizontal axis"));
  assert.equal(edit(source, "The same", "A: changed"), null);
  assert.equal(edit(source, "the x-axis", "# control"), null);
  assert.equal(fields(source).some(field => /warning|false|ggplot/.test(field.text)), false);
});
test("quoted list elements retain YAML quote spelling and decoded escapes", () => {
  const source = cell(String.raw`#| fig-alt:
#|   - "A \"blue\" chart with \\ paths."
#|   - 'Another chart.'`);
  assert.equal(fields(source).map(field => field.value ?? field.text).join(""), 'A "blue" chart with \\ paths.Another chart.');
  assert.equal(edit(source, "blue", "red").source, source.replace("blue", "red"));
  assert.equal(edit(source, "Another", "It's another").source, source.replace("Another", "It''s another"));
});
test("unsupported alt YAML controls and code remain protected", () => {
  for (const options of [
    "#| fig-alt: |2\n#|   Secret", "#| fig-alt:\n#|   - name: Secret", "#| fig-alt:\n#|   - &a Secret",
    "#| fig-alt:\n#|   - *a", "#| fig-alt:\n#|   - !tag Secret", "#| fig-alt: |\n#|     Secret",
    '#| fig-alt:\n#|   - "Secret"\n#|     continued', "#| fig-alt: |\n#|   Secret\tvalue",
  ]) assert.equal(fields(cell(options)).length, 0, options);
  assert.equal(parseDocument(cell('#| fig-alt: |\n#|   A literal description.'), "markdown").fields.some(field => field.yaml), false);
});
