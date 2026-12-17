import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { parseQuartoCell, renderQuartoCell } from "../../web/src/lib/prosemirror/cells.js";
import { quartoVisibleTextFields, replaceQuartoVisibleText } from "../../web/src/lib/prosemirror/quarto-caption.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

/** Editable text runs inside executable cells, in document order. */
function cellFields(doc) {
  const out = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "quarto_cell") return;
    node.descendants((child, childPos) => {
      if (child.isText) out.push({ text: child.text, from: pos + 1 + childPos, to: pos + 1 + childPos + child.nodeSize });
    });
  });
  return out;
}

function parsedDoc(source) {
  return schema.nodeFromJSON(parse(source, "quarto"));
}

function edited(source, index, value) {
  const doc = parsedDoc(source);
  const field = cellFields(doc)[index];
  assert.ok(field, `cell text ${index} is directly editable`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(value, field.from, field.to);
  return planTransaction({
    before,
    after: before.apply(tr),
    source,
    format: "quarto",
    map: createPositionMap(doc, source, "quarto"),
    transactions: [tr],
  });
}

function expectEdit(source, index, value, expected) {
  const plan = edited(source, index, value);
  assert.equal(plan.reason, undefined);
  assert.equal(plan.source, expected);
  const reparsed = parsedDoc(plan.source);
  assert.equal(serialize(reparsed.toJSON(), "quarto"), plan.source);
  assert.equal(cellFields(reparsed).length, cellFields(parsedDoc(source)).length);
}

test("the dashboard card cell title is directly editable and nothing else changes", () => {
  const source = "### Sales {.card}\n\n```{python}\n#| title: \"Totals\"\nprint(total)\n```\n";
  const doc = parsedDoc(source);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.deepEqual(cellFields(doc).map(field => field.text), ["Totals"]);
  expectEdit(source, 0, "Sales total", source.replace('"Totals"', '"Sales total"'));
});

test("the dashboard value box title is directly editable and keeps its other options", () => {
  const source = "```{r}\n#| title: \"Revenue\"\n#| content: valuebox\n#| color: success\npaste0(\"$\", format(total, big.mark = \",\"))\n```\n";
  const doc = parsedDoc(source);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.deepEqual(cellFields(doc).map(field => field.text), ["Revenue"]);
  expectEdit(source, 0, "Net revenue", source.replace('"Revenue"', '"Net revenue"'));
});

test("title, fig-cap and filename stay separately editable in source order", () => {
  const source = "```{python}\n#| title: \"Totals\"\n#| fig-cap: \"Figure caption\"\n#| filename: \"totals.csv\"\nprint(total)\n```\n";
  const doc = parsedDoc(source);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.deepEqual(cellFields(doc).map(field => field.text), ["Totals", "Figure caption", "totals.csv"]);
  expectEdit(source, 0, "Grand total", source.replace('"Totals"', '"Grand total"'));
  expectEdit(source, 1, "Caption revised", source.replace('"Figure caption"', '"Caption revised"'));
  expectEdit(source, 2, "summary.csv", source.replace('"totals.csv"', '"summary.csv"'));
});

test("identical text in the title, the code and nearby prose changes only the title", () => {
  const source = "The Totals are below.\n\n```{python}\n#| title: \"Totals\"\nprint(\"Totals\")\n```\n\nTotals again.\n";
  const doc = parsedDoc(source);
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.deepEqual(cellFields(doc).map(field => field.text), ["Totals"]);
  expectEdit(source, 0, "Sum", source.replace('#| title: "Totals"', '#| title: "Sum"'));
});

test("title edits work with the //| and %%| option prefixes", () => {
  const slashes = "```{r}\n//| title: \"Totals\"\nx\n```\n";
  const percent = "```{julia}\n%%| title: \"Totals\"\nx\n```\n";
  assert.deepEqual(cellFields(parsedDoc(slashes)).map(field => field.text), ["Totals"]);
  assert.deepEqual(cellFields(parsedDoc(percent)).map(field => field.text), ["Totals"]);
  expectEdit(slashes, 0, "Sums", slashes.replace('"Totals"', '"Sums"'));
  expectEdit(percent, 0, "Sums", percent.replace('"Totals"', '"Sums"'));
});

test("single-quoted titles are editable and refuse a typed single quote", () => {
  const source = "```{python}\n#| title: 'Totals'\nprint(1)\n```\n";
  assert.deepEqual(cellFields(parsedDoc(source)).map(field => field.text), ["Totals"]);
  expectEdit(source, 0, "Sums", source.replace("'Totals'", "'Sums'"));
  const refused = edited(source, 0, "Sum's");
  assert.ok(refused.reason !== undefined || !String(refused.source).includes("'Sum's'"));
});

test("CRLF titles keep their line endings when the field is rendered", () => {
  const raw = "```{python}\r\n#| title: \"Totals\"\r\n#| fig-cap: \"Figure\"\r\nprint(1)\r\n```\r\n";
  const cell = parseQuartoCell(raw);
  assert.ok(cell);
  const fields = quartoVisibleTextFields(raw);
  assert.deepEqual(fields.map(field => field.value), ["Totals", "Figure"]);
  const json = {
    attrs: cell.attrs,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Sums" }] },
      { type: "paragraph", content: [{ type: "text", text: "Figure" }] },
    ],
  };
  assert.equal(renderQuartoCell(json), raw.replace('"Totals"', '"Sums"'));
  const unchanged = {
    attrs: cell.attrs,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Totals" }] },
      { type: "paragraph", content: [{ type: "text", text: "Figure" }] },
    ],
  };
  assert.equal(renderQuartoCell(unchanged), raw);
});

test("a title with a caption keeps both fields, and the caption is not treated as the first field", () => {
  const raw = "```{r}\n#| title: \"Totals\"\n#| fig-cap: \"Figure\"\n1 + 1\n```\n";
  assert.deepEqual(quartoVisibleTextFields(raw).map(field => [field.kind, field.value]), [["title", "Totals"], ["fig-cap", "Figure"]]);
  assert.equal(replaceQuartoVisibleText(raw, quartoVisibleTextFields(raw), ["Sums", "Plot"]),
    raw.replace('"Totals"', '"Sums"').replace('"Figure"', '"Plot"'));
});

test("unquoted, duplicated, escaped and multi-line titles stay opaque source", () => {
  const unquoted = "```{python}\n#| title: Totals\nprint(1)\n```\n";
  const duplicated = "```{python}\n#| title: \"A\"\n#| title: \"B\"\nprint(1)\n```\n";
  const escaped = "```{python}\n#| title: \"Say \\\"hi\\\"\"\nprint(1)\n```\n";
  const multiline = "```{python}\n#| title: |\n#|   Totals\nprint(1)\n```\n";
  for (const source of [unquoted, duplicated, escaped, multiline]) {
    assert.deepEqual(quartoVisibleTextFields(source.slice(0, source.indexOf("print"))), [], source);
    assert.deepEqual(cellFields(parsedDoc(source)), [], source);
    assert.equal(serialize(parsedDoc(source).toJSON(), "quarto"), source);
  }
  const withCaption = "```{python}\n#| title: Totals\n#| fig-cap: \"Figure\"\nprint(1)\n```\n";
  assert.deepEqual(cellFields(parsedDoc(withCaption)).map(field => field.text), ["Figure"]);
});

test("a typed quote or backslash in a title is refused and leaves the cell source unchanged", () => {
  const raw = "```{python}\n#| title: \"Totals\"\nprint(1)\n```\n";
  const fields = quartoVisibleTextFields(raw);
  assert.equal(replaceQuartoVisibleText(raw, fields, ['Say "x"']), null);
  assert.equal(replaceQuartoVisibleText(raw, fields, ["a\\b"]), null);
  const cell = parseQuartoCell(raw);
  const quoted = { attrs: cell.attrs, content: [{ type: "paragraph", content: [{ type: "text", text: 'Say "x"' }] }] };
  assert.equal(renderQuartoCell(quoted), raw);
  const plan = edited("```{python}\n#| title: \"Totals\"\nprint(1)\n```\n", 0, 'Say "x"');
  assert.ok(plan.reason !== undefined || !String(plan.source).includes('#| title: "Say "x""'));
});

test("title text outside cell options is never editable", () => {
  const frontMatter = "---\ntitle: \"Front\"\n---\n\n```{python}\n#| echo: false\nprint(1)\n```\n";
  assert.deepEqual(cellFields(parsedDoc(frontMatter)), []);
  assert.equal(serialize(parsedDoc(frontMatter).toJSON(), "quarto"), frontMatter);

  const headerAttribute = "```{python title=\"Header\"}\nprint(1)\n```\n";
  assert.deepEqual(quartoVisibleTextFields(headerAttribute), []);
  assert.deepEqual(cellFields(parsedDoc(headerAttribute)), []);

  const comment = "```{python}\n#| echo: false\n# #| title: \"Comment\"\nprint(1)\n```\n";
  assert.deepEqual(quartoVisibleTextFields(comment), []);

  const code = "```{python}\nplt.title(\"Code\")\n#| title: \"After code\"\n```\n";
  assert.deepEqual(cellFields(parsedDoc(code)).length, 0);
  assert.equal(serialize(parsedDoc(code).toJSON(), "quarto"), code);

  const inlineOption = "```{python}\n#| echo: false  # title: \"Trailing\"\nprint(1)\n```\n";
  assert.deepEqual(quartoVisibleTextFields(inlineOption), []);
});

test("raw blocks and non-executable listings keep their present source", () => {
  const raw = "```{=html}\n#| title: \"Raw\"\n<p>x</p>\n```\n";
  const listing = "```{.python}\n#| title: \"Listing\"\nprint(1)\n```\n";
  for (const source of [raw, listing]) {
    assert.deepEqual(cellFields(parsedDoc(source)), [], source);
    assert.equal(serialize(parsedDoc(source).toJSON(), "quarto"), source);
  }
  assert.equal(parseQuartoCell(raw), null);
  assert.equal(parseQuartoCell(listing), null);
});
