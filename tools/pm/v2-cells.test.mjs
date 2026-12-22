import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { planHeading } from "../../web/src/lib/compiler-visual/source/headings.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";

const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixture = id => {
  const found = fixtures.find(item => item.id === id);
  assert.ok(found, id);
  return found.source;
};
const captions = snapshot => snapshot.fields.filter(field => field.caption);
const shown = snapshot => captions(snapshot).map(field => field.value ?? field.text).join("");
const replace = (snapshot, field, text, from = 0, to = field.text.length) =>
  planEdit(snapshot, { kind: "replace", id: field.id, from, to, text });
const cell = (option, fence = "```", head = "{r}") => `Before.\n\n${fence}${head}\n#| label: fig-a\n#| ${option}\nplot(x)\n${fence}\n\nAfter.\n`;
const findBlock = (blocks, test) => {
  for (const block of blocks) {
    const found = test(block) ? block : findBlock(block.children || [], test);
    if (found) return found;
  }
  return null;
};
// The cell is one gapless run of protected slices and captions.
function assertTiled(source, snapshot) {
  const owner = findBlock(snapshot.blocks, block => block.children?.some(child => child.inline?.some(item => item.caption)));
  let at = owner.from;
  for (const child of owner.children) {
    assert.equal(child.from, at);
    if (child.kind === "opaque") assert.equal(child.text, source.slice(child.from, child.to));
    at = child.to;
  }
  assert.equal(at, owner.to);
  assert.equal(owner.children[0].kind, "opaque");
  assert.equal(owner.children.at(-1).kind, "opaque");
}

for (const [id, caption, ...subcaptions] of [
  ["quarto.cell.fig-cap", "Histogram of the sample."],
  ["quarto.cell.tbl-cap", "Regression coefficients."],
  ["quarto.cell.fig-alt", "Process."],
  ["quarto.cell.fig-subcap", "Two plots.", "left", "right"],
  ["quarto.cell.in-div", "Margin plot."],
  ["quarto.cell.slash-prefix", "Network diagram."],
  ["quarto.cell.percent-prefix", "The data processing workflow."],
  ["quarto.diagram.mermaid-file", "Process diagram loaded from disk."],
]) for (const newline of ["\n", "\r\n"]) {
  test(`${id}: consecutive caption edits keep every other byte (${newline.length})`, () => {
    let source = fixture(id).replaceAll("\n", newline), before = caption;
    for (const after of ["Zebra", "ZebraX", "", "Émile's 😀 plot"]) {
      const snapshot = parseDocument(source, "quarto");
      assert.deepEqual(captions(snapshot).map(field => field.text), [before, ...subcaptions]);
      assertTiled(source, snapshot);
      const [field] = captions(snapshot), plan = replace(snapshot, field, after);
      assert.equal(plan?.source, source.slice(0, field.from) + after + source.slice(field.from + before.length));
      assert.equal(plan.caret, field.from + after.length);
      source = plan.source; before = after;
    }
    assert.equal(source, fixture(id).replaceAll("\n", newline).replace(caption, before));
  });
}

test("captions over several lines are editable", () => {
  for (const [id, texts] of [
    ["quarto.cell.multi-line-value", ["A caption that runs", "across two lines."]],
    ["quarto.cell.several-figures", ["Scatter", "Histogram"]],
    ["quarto.cell.yaml-list-value", ["One", "Two"]],
  ]) {
    const source = fixture(id), snapshot = parseDocument(source, "quarto"), fields = captions(snapshot);
    assert.deepEqual(fields.map(field => field.text), texts, id);
    assertTiled(source, snapshot);
    for (const field of fields) {
      assert.equal(replace(snapshot, field, "Zebra").source, source.slice(0, field.from) + "Zebra" + source.slice(field.to));
    }
  }
});

test("captions without one literal quoted scalar stay one protected cell", () => {
  const sources = ["quarto.cell.expr-option", "quarto.cell.knitr-chunk-header", "quarto.cell.unexecuted-double-brace", "quarto.cell.option-after-blank-line", "quarto.cell.comment"].map(fixture);
  for (const option of ["fig-cap: Unquoted", "fig-cap: [\"A\", \"B\"]", "fig-cap: \"A\" # note", "fig-cap: \"open", "fig-cap:\"A\"", "fig-cap: 'it's'",
    String.raw`fig-cap: "A\tB"`, String.raw`fig-cap: "The $\\alpha$ level"`, String.raw`fig-cap: 'A\'`, "fig-cap: \"A\tB\"", "  fig-cap: \"nested\"", "fig-alt: \"Alt\""]) sources.push(cell(option));
  for (const source of sources) {
    const snapshot = parseDocument(source, "quarto");
    assert.deepEqual(captions(snapshot), [], source);
    const from = source.indexOf("```"), to = source.lastIndexOf("```") + 3;
    assert.ok(findBlock(snapshot.blocks, block => block.kind === "opaque" && block.from === from && block.to === to), source);
  }
});

test("only closed executable Quarto fences expose options above the first code line", () => {
  const caption = "fig-cap: \"Cap\"";
  for (const source of [
    cell(caption, "```", "r"), cell(caption, "```", "{.r}"), cell(caption, "```", "{=html}"), cell(caption, "~~~"),
    cell(caption, "```", "{mermaid}"), cell(caption, "    ```"), `\`\`\`{r}\n#| ${caption}\nplot(x)\n`,
    `\`\`\`{r}\nx <- 1\n#| ${caption}\n\`\`\`\n`, `\`\`\`{r}\n\n#| ${caption}\n\`\`\`\n`,
    "````\n" + cell(caption) + "````\n",
  ]) assert.deepEqual(captions(parseDocument(source, "quarto")), [], source);
  assert.deepEqual(captions(parseDocument(cell(caption), "markdown")), []);
  for (const [fence, head] of [["````", "{r}"], ["```", "{r, echo=FALSE}"], ["```", "{python}"], ["```", " {r}"]]) {
    assert.equal(shown(parseDocument(cell(caption, fence, head), "quarto")), "Cap");
  }
});

test("both captions of one cell edit independently", () => {
  const source = cell("fig-cap: \"Figure\"\n#| echo: false\n#| tbl-cap: 'Table'");
  const snapshot = parseDocument(source, "quarto"), [figure, table] = captions(snapshot);
  assertTiled(source, snapshot);
  assert.equal(replace(snapshot, figure, "One").source, source.replace("Figure", "One"));
  assert.equal(replace(snapshot, table, "Two").source, source.replace("Table", "Two"));
});

test("typed text gets Markdown escapes inside the caption's own YAML quoting", () => {
  const typed = `p < 5 "a" it's \\ *b* [c]`;
  for (const [quote, spelled] of [
    ['"', String.raw`p \\< 5 \"a\" it's \\\\ \\*b\\* \\[c\\]`],
    ["'", String.raw`p \< 5 "a" it''s \\ \*b\* \[c\]`],
  ]) {
    const source = cell(`fig-cap: ${quote}Old${quote}`), expected = source.replace("Old", () => spelled);
    const once = parseDocument(source, "quarto");
    assert.equal(replace(once, captions(once)[0], typed).source, expected);
    const fresh = parseDocument(expected, "quarto");
    assert.equal(shown(fresh), typed);
    assertTiled(expected, fresh);
    // One keystroke at a time reaches the same bytes and never locks the caption.
    let current = cell(`fig-cap: ${quote}${quote}`);
    for (const char of typed) {
      const snapshot = parseDocument(current, "quarto"), last = captions(snapshot).at(-1);
      const plan = replace(snapshot, last, char, last.text.length);
      assert.ok(plan, `${quote}${char}`);
      current = plan.source;
    }
    assert.equal(current, expected);
  }
});

test("escapes are atomic and are removed whole", () => {
  for (const [value, escape, left] of [["'it''s'", "''", "'its'"], [String.raw`"a\"b"`, '\\"', '"ab"'], [String.raw`"a\\*b"`, String.raw`\\*`, '"ab"']]) {
    const source = cell(`fig-cap: ${value}`), snapshot = parseDocument(source, "quarto");
    const field = captions(snapshot).find(item => item.text === escape);
    assert.ok(field, value);
    assert.equal(replace(snapshot, field, "x", 1), null);
    assert.equal(replace(snapshot, field, "").source, source.replace(value, () => left));
  }
});

test("inline Markdown in a caption keeps its native spelling", () => {
  const source = cell(String.raw`fig-cap: "The **bold\\* word** and $x$ in @fig-b here"`), snapshot = parseDocument(source, "quarto");
  const bold = captions(snapshot).filter(field => field.marks.includes("strong"));
  assert.deepEqual(bold.map(field => field.value ?? field.text), ["bold", "*", " word"]);
  assert.equal(captions(snapshot).some(field => /[$@]/.test(field.text)), false);
  assert.equal(replace(snapshot, bold[2], " term").source, source.replace(" word", " term"));
});

test("captions refuse structure, marks, headings and unsafe characters", () => {
  const source = cell("fig-cap: \"Some **bold** text\""), snapshot = parseDocument(source, "quarto");
  for (const field of captions(snapshot)) {
    for (const op of [{ kind: "split", from: 1 }, { kind: "join" }, { kind: "mark", mark: "strong", from: 0, to: 4 }, { kind: "mark", mark: "em", from: 0, to: 4 }]) {
      assert.equal(planEdit(snapshot, { id: field.id, ...op }), null, op.kind);
    }
    for (const text of ["a\nb", "a\r\nb", "a\rb", "\t", "\0", "\u0085", "\u2028"]) assert.equal(replace(snapshot, field, text), null, JSON.stringify(text));
    assert.equal(planHeading(snapshot, { anchor: field.from, head: field.from }, 1), null);
  }
});

test("prose around a captioned cell still edits and cannot join it", () => {
  const source = cell("fig-cap: \"Cap\""), snapshot = parseDocument(source, "quarto");
  for (const text of ["Before.", "After."]) {
    const field = snapshot.fields.find(item => item.text === text);
    assert.equal(replace(snapshot, field, "Prose.").source, source.replace(text, "Prose."));
  }
  assert.equal(planEdit(snapshot, { kind: "join", id: snapshot.fields.find(item => item.text === "After.").id }), null);
});
