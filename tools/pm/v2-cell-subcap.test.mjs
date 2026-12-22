import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const cell = (options, newline = "\n") => `Before.\n\n\`\`\`{r}\n#| label: fig-a\n${options}\n#| echo: false\nplot(x)\n\`\`\`\n\nAfter.\n`.replaceAll("\n", newline);
const owner = snapshot => snapshot.blocks.find(block => block.children?.some(child => child.caption));
const captions = snapshot => owner(snapshot)?.children.filter(child => child.caption) ?? [];
const visible = caption => caption.inline.map(field => field.value ?? field.text ?? "").join("");
const shown = source => captions(parseDocument(source, "quarto")).map(visible);
/** Replace `before` inside the one caption field that holds it. */
function edit(source, before, text) {
  const snapshot = parseDocument(source, "quarto"), fields = snapshot.fields.filter(field => field.caption && field.text.includes(before));
  assert.equal(fields.length, 1, `one caption field must hold ${before}`);
  const from = fields[0].text.indexOf(before);
  return planEdit(snapshot, { kind: "replace", id: fields[0].id, from, to: from + before.length, text });
}
/** Protected slices and captions cover the cell without gaps. */
function assertTiled(source) {
  const block = owner(parseDocument(source, "quarto"));
  let at = block.from;
  for (const child of block.children) {
    assert.equal(child.from, at);
    if (child.kind === "opaque") assert.equal(child.text, source.slice(child.from, child.to));
    at = child.to;
  }
  assert.equal(at, block.to);
  assert.equal(source.slice(block.from, block.to), source.slice(source.indexOf("```"), source.lastIndexOf("```") + 3));
}

for (const newline of ["\n", "\r\n"]) for (const [options, texts] of [
  ['#| fig-cap:\n#|   - "First plot"\n#|   - \'Second one\'', ["First plot", "Second one"]],
  ["#| tbl-cap:\n#|   - First table\n#|   - Second table # note", ["First table", "Second table"]],
  ['#| fig-subcap:\n#|   - "Linear"\n#|   - Log scale', ["Linear", "Log scale"]],
  ['#| tbl-cap: "Two tables."\n#| tbl-subcap:\n#|   - "Before it"\n#|   - "After it"', ["Two tables.", "Before it", "After it"]],
  ['#| fig-subcap: ["left", \'right\' ,"a, b"]', ["left", "right", "a, b"]],
  ['#| tbl-subcap: [ "only" ]', ["only"]],
  ["#| fig-cap: |\n#|   A caption that runs\n#|   across two lines.", ["A caption that runs", "across two lines."]],
  ["#| tbl-cap: >-\n#|   A folded caption: one,\n#|   # two.", ["A folded caption: one,", "# two."]],
]) test(`${options.split("\n").at(-1)}: literal values and exact edits (${newline.length})`, () => {
  const source = cell(options, newline);
  assert.deepEqual(shown(source), texts);
  assertTiled(source);
  for (const text of texts) for (const next of ["Zebra", "Émile 😀"]) {
    const at = source.indexOf(text), plan = edit(source, text, next);
    assert.equal(plan?.source, source.slice(0, at) + next + source.slice(at + text.length));
    assert.equal(plan.caret, at + next.length);
    assertTiled(plan.source);
  }
  for (const text of ["a\nb", "a\r\nb", "a\tb"]) assert.equal(edit(source, texts[0], text), null);
});

const typed = ` p < 5 "a" it's \\ *b* [c] \`d\` ^e ~f`;
// Bare script markers could pair across the lines of a block scalar, so only a block escapes them.
for (const [style, option, spelled] of [
  ["double", '#| fig-subcap:\n#|   - "Old"', String.raw` p \\< 5 \"a\" it's \\\\ \\*b\\* \\[c\\] ${"\\\\`d\\\\`"} ^e ~f`],
  ["inline list", '#| fig-subcap: ["Old", "x"]', String.raw` p \\< 5 \"a\" it's \\\\ \\*b\\* \\[c\\] ${"\\\\`d\\\\`"} ^e ~f`],
  ["single", "#| fig-cap:\n#|   - 'Old'", String.raw` p \< 5 "a" it''s \\ \*b\* \[c\] ${"\\`d\\`"} ^e ~f`],
  ["plain", "#| fig-cap:\n#|   - Old", String.raw` p \< 5 "a" it's \\ \*b\* \[c\] ${"\\`d\\`"} ^e ~f`],
  ["block", "#| fig-cap: |\n#|   Old\n#|   Last", String.raw` p \< 5 "a" it's \\ \*b\* \[c\] ${"\\`d\\`"} \^e \~f`],
]) test(`typed Markdown stays text in a ${style} value`, () => {
  const source = cell(option), expected = source.replace("Old", () => `Old${spelled}`);
  assert.equal(edit(source, "Old", `Old${typed}`).source, expected);
  assert.equal(shown(expected)[0], `Old${typed}`);
  assertTiled(expected);
  // One keystroke at a time reaches the same bytes and never locks the value.
  let current = source;
  for (const char of typed) {
    const snapshot = parseDocument(current, "quarto"), last = captions(snapshot)[0]?.inline.at(-1);
    assert.ok(last, char);
    const plan = planEdit(snapshot, { kind: "replace", id: last.id, from: last.text.length, to: last.text.length, text: char });
    assert.ok(plan, char);
    current = plan.source;
  }
  assert.equal(current, expected);
});
test("a typed citation stays bare, as in prose", () => {
  for (const option of ['#| fig-subcap:\n#|   - "Old"', '#| fig-subcap: ["Old"]', "#| fig-cap:\n#|   - 'Old'", "#| fig-cap:\n#|   - Old", "#| fig-cap: |\n#|   Old"]) {
    const source = cell(option), plan = edit(source, "Old", "See @fig-b now");
    assert.equal(plan.source, source.replace("Old", "See @fig-b now"));
    const fields = parseDocument(plan.source, "quarto").fields.filter(field => field.caption);
    assert.deepEqual(fields.map(field => field.text), ["See ", " now"]);
  }
  // YAML reserves a leading "@", so a plain item is quoted.
  const source = cell("#| fig-cap:\n#|   - Old");
  assert.equal(edit(source, "Old", "@fig-b now").source, source.replace("Old", '"@fig-b now"'));
});
for (const newline of ["\n", "\r\n"]) test(`quoting an item ignores dollars in the code beside it (${newline.length})`, () => {
  const source = '```{r}\n#| label: df$z\n#| fig-cap:\n#|   - Old\nplot(df$x, df$y)\n```\n\nAfter.\n'.replaceAll("\n", newline);
  for (const text of ["a: b", "Old:", "2024", ""]) {
    const quoted = edit(source, "Old", text);
    assert.equal(quoted?.source, source.replace("Old", JSON.stringify(text)), text);
    assert.deepEqual(shown(quoted.source), [text]);
    const snapshot = parseDocument(quoted.source, "quarto"), [field] = captions(snapshot)[0].inline;
    const next = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: "New: 1" });
    assert.equal(next?.source, source.replace("Old", '"New: 1"'));
  }
});
test("quoting an item is still refused when a dollar would become math", () => {
  const source = cell("#| fig-cap:\n#|   - Fit $y$ here\n#|   - Costs $5 and $x").replace("plot(x)", "plot(df$x, df$y)");
  assert.deepEqual(shown(source), ["Fit $y$ here", "Costs $5 and $x"]);
  assert.equal(edit(source, "and ", "a: b"), null); // "$5 a: b$" closes.
  assert.equal(edit(source, "and ", "ab"), null);
  const plan = edit(source, "and ", "a: b ");
  assert.equal(plan.source, source.replace("Costs $5 and $x", () => '"Costs $5 a: b $x"'));
  assert.equal(edit(source, " here", ": here").source, source.replace("Fit $y$ here", () => '"Fit $y$: here"'));
});
test("quoting front matter ignores dollars in a protected entry beside it", () => {
  const source = "---\nsubtitle: [$a]\ntitle: Old\nauthor: [$b, $c]\n---\n\nText.\n";
  const snapshot = parseDocument(source, "quarto"), field = snapshot.fields.find(item => item.text === "Old");
  for (const text of ["a: b", ""]) assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 3, text })?.source, source.replace("Old", JSON.stringify(text)));
});
test("a typed dollar is escaped in every style", () => {
  for (const [option, spelled] of [['#| fig-subcap: ["Old"]', "\\\\$x\\\\$"], ["#| fig-cap:\n#|   - Old", "\\$x\\$"], ["#| fig-cap: |\n#|   Old", "\\$x\\$"]]) {
    const source = cell(option), plan = edit(source, "Old", "$x$");
    assert.equal(plan.source, source.replace("Old", () => spelled));
    assert.deepEqual(shown(plan.source), ["$x$"]);
  }
});
test("a plain item is quoted only when YAML needs it, around its Markdown escapes", () => {
  const source = cell("#| tbl-subcap:\n#|   - Old # kept\n#|   - Other");
  // Markdown escapes the "#", so YAML sees no comment and the item stays plain.
  for (const [text, spelled] of [["a: b", '"a: b"'], ["a #b", String.raw`a \#b`], ["2024", '"2024"'], ["- a", '"- a"'],
    ['"q" *b*', String.raw`"\"q\" \\*b\\*"`], ["A: \\", String.raw`"A: \\\\"`]]) {
    const plan = edit(source, "Old", text);
    assert.equal(plan.source, source.replace("Old", () => spelled), text);
    assert.deepEqual(shown(plan.source), [text, "Other"]);
  }
});
test("items clear and refill, and block lines cannot vanish", () => {
  for (const [option, cleared] of [["#| fig-cap:\n#|   - Old\n#|   - x", '""'], ['#| fig-cap:\n#|   - "Old"\n#|   - x', '""'], ['#| fig-subcap: ["Old", "x"]', '""'], ["#| fig-subcap: ['Old', 'x']", "''"]]) {
    const source = cell(option), empty = edit(source, "Old", "").source;
    assert.equal(empty, source.replace(/(["']?)Old\1/, cleared));
    const snapshot = parseDocument(empty, "quarto"), [field] = captions(snapshot)[0].inline;
    assert.equal(field.text, "");
    const refill = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "New: 1" });
    assert.equal(refill.source, empty.replace(cleared, `${cleared[0]}New: 1${cleared[0]}`));
  }
  const block = cell("#| fig-cap: |\n#|   First line\n#|   second");
  for (const text of ["", " moved"]) assert.equal(edit(block, "First line", text), null);
  const item = cell("#| fig-cap:\n#|   - First plot"), shorter = edit(item, "First", "").source;
  assert.deepEqual(shown(shorter), [" plot"]);
});
test("Markdown inside one list item stays markup", () => {
  const source = cell('#| fig-subcap:\n#|   - "The **bold** $x$ word"\n#|   - See *this* one');
  const snapshot = parseDocument(source, "quarto"), fields = snapshot.fields.filter(field => field.caption);
  assert.deepEqual(fields.filter(field => field.marks.includes("strong")).map(field => field.text), ["bold"]);
  assert.deepEqual(fields.filter(field => field.marks.includes("em")).map(field => field.text), ["this"]);
  assert.equal(fields.some(field => field.text.includes("$")), false);
  assert.equal(edit(source, "bold", "new").source, source.replace("bold", "new"));
  assert.equal(edit(source, "this", "that").source, source.replace("this", "that"));
});
test("other prefixes and indented cells work like fig-alt", () => {
  for (const [head, prefix] of [["{mermaid}", "%%|"], ["{dot}", "//|"], ["{python}", "#|"]]) for (const indent of ["", "  "]) {
    const source = [`\`\`\`${head}`, `${prefix} fig-cap:`, `${prefix}   - Old item`, `${prefix} fig-subcap: ["a1", "b2"]`, "body", "```", ""].map(line => line && indent + line).join("\n");
    assert.deepEqual(shown(source), ["Old item", "a1", "b2"]);
    assert.equal(edit(source, "Old", "New").source, source.replace("Old", "New"));
    assert.equal(edit(source, "b2", "c").source, source.replace("b2", "c"));
  }
});
test("values that are not plainly literal keep their option protected", () => {
  for (const option of [
    '#| fig-cap:\n#|   - "One"\n#|     goes on', "#| fig-cap:\n#|   - One\n#|     goes on", '#| fig-cap:\n#|   - "One\n#|     goes on"', // continued items
    "#| fig-cap:\n#|   - One\n#|\n#|     goes on", "#| fig-cap: |\n#|   One\n#|\n#|   Two", // blank lines
    "#| fig-cap: |2\n#|   One", "#| fig-cap: |\n#|     One", "#| fig-cap: |\n#|   One\n#|     Two", "#| fig-cap:\n#|     - One", "#| fig-cap:\n#|   One", // indentation
    "#| fig-cap:\n#|   # note\n#|   - One", "#| fig-cap:\n#|   - &a One", "#| fig-cap:\n#|   - *a", "#| fig-cap:\n#|   - !tag One", "#| fig-cap: !expr f(x)", "#| fig-cap:\n#|   - !expr f(x)",
    "#| fig-cap:\n#|   - One\n#|   - name: Two", "#| fig-cap:\n#|   - One\n#|   - true", "#| fig-cap:\n#|   - [a, b]", "#| fig-cap:\n#|   - a\tb",
    "#| fig-cap:\n#|   - The \\alpha level", String.raw`#| fig-cap:${"\n"}#|   - "A\tB"`, // escapes that cannot be decoded
    "#| fig-cap: |\n#|   An *emphasis\n#|   across* lines", "#| fig-cap: |\n#|   A $x$ value", "#| fig-cap: |\n#|   See [this\n#|   link](x)", // Markdown in a block
    "#| fig-subcap: |\n#|   One", '#| fig-cap: ["A", "B"]', "#| fig-subcap: [left, right]", '#| fig-subcap: ["a", right]', '#| fig-subcap: ["a"] # note',
    '#| fig-subcap: ["a",', '#| fig-subcap: ["a" "b"]', "#| fig-subcap: []", '#| fig-subcap: [["a"], "b"]', '#| fig-subcap: ["a\tb"]', '#|   fig-subcap: ["a"]',
    '#| lst-cap:\n#|   - "One"',
  ]) assert.deepEqual(shown(cell(option)), [], option);
  assert.equal(owner(parseDocument(cell('#| fig-subcap: ["a"]'), "markdown")), undefined);
});
test("one-line captions and fig-alt keep their own spelling rules", () => {
  const caption = cell('#| fig-cap: "Old"'), alt = cell("#| fig-alt:\n#|   - Old *one*\n#|     goes on");
  assert.equal(edit(caption, "Old", "*a* @b").source, caption.replace("Old", String.raw`\\*a\\* @b`));
  assert.deepEqual(shown(alt), ["Old *one*", "goes on"]);
  assert.equal(edit(alt, "Old", "*New"), null);
});
