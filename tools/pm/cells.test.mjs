import assert from "node:assert/strict";
import test from "node:test";
import { parseQuartoCell, quartoCellSourceRange, renderQuartoCell, replaceQuartoCellBody } from "../../web/src/lib/prosemirror/cells.js";
import { quartoVisibleTextFields, replaceQuartoVisibleText } from "../../web/src/lib/prosemirror/quarto-caption.js";

test("a Quarto cell retains fence, options, body line endings, and trailing whitespace", () => {
  const raw = "```{r, label=summary}\r\n#| echo: false\r\n#| fig-cap: \"Summary\"\r\n\r\nsummary(x)\r\n```\r\n\r\n";
  const cell = parseQuartoCell(raw, { cellIndex: 2, startLine: 8 });
  assert.ok(cell);
  assert.equal(cell.attrs.language, "r");
  assert.equal(cell.attrs.headerOptions, ", label=summary");
  assert.equal(cell.attrs.optionSource, "#| echo: false\r\n#| fig-cap: \"Summary\"\r\n");
  assert.equal(cell.attrs.body, "\r\nsummary(x)\r\n");
  assert.equal(cell.attrs.cellIndex, 2);
  assert.equal(renderQuartoCell(cell), raw);
});

test("body and options edits preserve the original fence and option boundaries", () => {
  const raw = "```{python}\n#| echo: false\nprint('before')\n```\n\n";
  const cell = parseQuartoCell(raw);
  assert.ok(cell);
  const updated = { ...cell, attrs: { ...cell.attrs, optionSource: "#| echo: true\n#| label: demo\n", body: "print('after')" } };
  assert.equal(renderQuartoCell(updated), "```{python}\n#| echo: true\n#| label: demo\nprint('after')\n```\n\n");
});

test("adding fence options to an initially empty option range preserves the code body", () => {
  const raw = "~~~{r}\nx <- 1\n~~~\n";
  const cell = parseQuartoCell(raw);
  assert.ok(cell);
  assert.equal(cell.attrs.headerOptionsFrom, cell.attrs.headerOptionsTo);
  const updated = { ...cell, attrs: { ...cell.attrs, headerOptions: ", echo=FALSE", body: "x <- 2" } };
  assert.equal(renderQuartoCell(updated), "~~~{r, echo=FALSE}\nx <- 2\n~~~\n");
});

test("deleting the last code line retains a newline before the closing fence", () => {
  const raw = "```{r}\nx <- 1\n````\n";
  const cell = parseQuartoCell(raw);
  assert.ok(cell);
  assert.equal(renderQuartoCell({ ...cell, attrs: { ...cell.attrs, body: "" } }), "```{r}\n````\n");
  assert.equal(renderQuartoCell({ ...cell, attrs: { ...cell.attrs, body: "x <- 2" } }), "```{r}\nx <- 2\n````\n");
});

test("source ranges and guarded code-only splices identify exact native bytes", () => {
  const raw = "```{r}\nx <- 1\n```\n";
  const cell = parseQuartoCell(raw);
  assert.ok(cell);
  assert.deepEqual(quartoCellSourceRange(cell, 12), { from: 12, to: 12 + raw.length, expected: raw });
  const source = "prefix\n" + raw + "suffix";
  const from = 7 + cell.attrs.bodyFrom;
  const to = 7 + cell.attrs.bodyTo;
  assert.deepEqual(replaceQuartoCellBody(source, { from, to, expected: cell.attrs.body }, "x <- 3"), {
    from, to, expected: cell.attrs.body, insert: "x <- 3\n",
  });
  assert.equal(replaceQuartoCellBody(source, { from, to, expected: "wrong" }, "x <- 3"), null);
});

test("only closed executable Quarto fences become editable cells", () => {
  assert.equal(parseQuartoCell("```python\nx = 1\n```"), null);
  assert.equal(parseQuartoCell("```{r}\nx = 1\n"), null);
  assert.equal(parseQuartoCell("```{r}\nx = 1\n```\nnot trailing whitespace"), null);
});

test("literal captions and summaries expose only unique option values", () => {
  const raw = `\`\`\`{r}\n#| fig-cap: ["First", "Second"]\n#| code-summary: "Run code"\n1 + 1\n\`\`\`\n`;
  const fields = quartoVisibleTextFields(raw);
  assert.deepEqual(fields.map(field => field.value), ["First", "Second", "Run code"]);
  assert.equal(replaceQuartoVisibleText(raw, fields, ["First edit", "Second edit", "Run code"]),
    raw.replace('["First", "Second"]', '["First edit", "Second edit"]'));
  const duplicate = `\`\`\`{r}\n#| fig-cap: "One"\n#| fig-cap: Two\n1 + 1\n\`\`\`\n`;
  assert.deepEqual(quartoVisibleTextFields(duplicate), [], "a duplicate key is left opaque even when one value is unquoted");
});

test("cell rendering accepts JSON child text and preserves changed options", () => {
  const raw = `\`\`\`{r}\n#| fig-cap: "Caption"\nx <- 1\n\`\`\`\n`;
  const cell = parseQuartoCell(raw);
  assert.ok(cell);
  const json = { attrs: cell.attrs, content: [{ type: "paragraph", content: [{ type: "text", text: "Caption changed" }] }] };
  assert.equal(renderQuartoCell(json), raw.replace('fig-cap: "Caption"', 'fig-cap: "Caption changed"'));
  const changedOptions = { attrs: { ...cell.attrs, optionSource: '#| fig-cap: "New option"\n' }, content: cell.content };
  assert.equal(renderQuartoCell(changedOptions), raw.replace('fig-cap: "Caption"', 'fig-cap: "New option"'));
});
