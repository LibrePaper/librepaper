import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs } from "../../web/src/lib/prosemirror/core.js";
import { parseQuartoCell, renderQuartoCell } from "../../web/src/lib/prosemirror/cells.js";
import { parseMarkdown, serializeMarkdown } from "../../web/src/lib/prosemirror/markdown.js";
import { quartoCaption, replaceQuartoCaption } from "../../web/src/lib/prosemirror/quarto-caption.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("caption scanner only reads a block's opening fence and leading cell options", () => {
  const nested = "::: note\n```{#lst-nested lst-cap=\"Nested code\"}\ntext\n```\n:::\n";
  const nestedFence = "```{=html}\n<pre>\n```{#lst-nested lst-cap=\"Nested code\"}\ntext\n```\n</pre>\n```\n";
  const inlineCode = "An inline ` ```{#lst-inline lst-cap=\"Not a caption\"} ` example.\n";
  assert.equal(quartoCaption(nested), null);
  assert.equal(quartoCaption(nestedFence), null);
  assert.equal(quartoCaption(inlineCode), null);
  assert.equal(quartoCaption("text before\n```{#lst-nested lst-cap=\"Nested code\"}\n```\n"), null);
});

test("caption scanner rejects duplicate keys even when one value is unquoted", () => {
  const headerDuplicate = '```{#lst-a lst-cap="Caption" .python lst-cap=other}\ncode\n```';
  const optionDuplicate = '```{r}\n#| fig-cap: "Figure title"\n#| tbl-cap: unquoted\ncode\n```';
  assert.equal(quartoCaption(headerDuplicate), null);
  assert.equal(quartoCaption(optionDuplicate), null);
});

test("listing captions stop at their closing quote when other attributes follow", () => {
  const listing = '```{#lst-a .python lst-cap="Example code" data-kind=source}\nprint(1)\n```';
  assert.deepEqual(quartoCaption(listing), {
    from: listing.indexOf("Example code"),
    to: listing.indexOf("Example code") + "Example code".length,
    value: "Example code",
    quote: '"',
  });
  assert.equal(replaceQuartoCaption(listing, "Updated code"), listing.replace("Example code", "Updated code"));
});

test("tbl-cap edits use the executable cell option field and preserve code", () => {
  const source = "```{r}\n#| label: tbl-stats\n#| tbl-cap: \"Descriptive statistics.\"\nknitr::kable(summary_df)\n```";
  const cell = parseQuartoCell(source);
  assert.ok(cell);
  const originalBody = cell.attrs.body;
  const originalHeader = cell.attrs.headerOptions;
  const originalOptions = cell.attrs.optionSource;
  const editedOptions = originalOptions.replace('tbl-cap: "Descriptive statistics."', 'tbl-cap: "Summary statistics."');
  assert.notEqual(editedOptions, originalOptions);

  const editedSource = renderQuartoCell({ attrs: { ...cell.attrs, optionSource: editedOptions } });
  const expected = source.replace('tbl-cap: "Descriptive statistics."', 'tbl-cap: "Summary statistics."');
  assert.equal(editedSource, expected);
  assert.equal(parseQuartoCell(editedSource).attrs.body, originalBody);
  assert.equal(parseQuartoCell(editedSource).attrs.headerOptions, originalHeader);
});

test("lst-cap edits replace only the atomic listing source through the planner", () => {
  const listing = '```{#lst-example .python lst-cap="Example Python code"}\ndef hello():\n    print("Hello, world!")\n```';
  const source = `Before the listing.\n\n${listing}\n\nAfter the listing.\n`;
  const before = schema.nodeFromJSON(parseMarkdown(source, "quarto"));
  assert.equal(serializeMarkdown(before.toJSON(), "quarto"), source);
  const map = createPositionMap(before, source, "quarto");
  const state = EditorState.create({ schema, doc: before });
  let found = null;
  before.descendants((node, pos) => {
    if (!found && node.type.name === "raw_block" && node.attrs.value.trim() === listing) found = { node, pos };
  });
  assert.ok(found, "the listing is represented by one source atom");

  const updated = found.node.attrs.value.replace('lst-cap="Example Python code"', 'lst-cap="Analysis source code"');
  const transaction = state.tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, value: updated });
  const after = state.apply(transaction);
  const plan = planTransaction({ before: state, after, source, format: "quarto", map, transactions: [transaction] });
  const expected = source.replace('lst-cap="Example Python code"', 'lst-cap="Analysis source code"');
  assert.equal(plan.source, expected);
  assert.equal(plan.source.slice(plan.source.indexOf("def hello()"), plan.source.indexOf("```", plan.source.indexOf("def hello()"))),
    source.slice(source.indexOf("def hello()"), source.indexOf("```", source.indexOf("def hello()"))));
  assert.equal(plan.source.slice(0, plan.source.indexOf(updated.trim())), source.slice(0, source.indexOf(listing)));
  assert.equal(plan.source.slice(plan.source.indexOf("After the listing.")), source.slice(source.indexOf("After the listing.")));
});
