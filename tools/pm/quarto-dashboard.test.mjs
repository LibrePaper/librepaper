import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editText(source, fromText, toText) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(fromText);
    if (at >= 0) range = { from: pos + at, to: pos + at + fromText.length };
  });
  assert.ok(range, `editable text exists: ${fromText}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(toText, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "quarto",
    map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "quarto")).toJSON(), "quarto"), result.source);
  return result.source;
}

function blockNames(source) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const names = [];
  doc.forEach(node => names.push(node.type.name));
  return names;
}

test("card heading title is editable while the .card attribute stays byte-exact", () => {
  const source = "### Sales {.card}\n\nTotal sales this quarter.\n";
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(0).type.name, "heading");
  assert.equal(doc.child(0).attrs.optional, " {.card}");
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  const changed = editText(source, "Sales", "Revenue");
  assert.equal(changed, "### Revenue {.card}\n\nTotal sales this quarter.\n");
  assert.equal(editText(changed, "Revenue", "Sales"), source);
});

test("card heading title attribute is preserved and body prose stays editable", () => {
  const source = "### Revenue {.card title=\"Q4 revenue\"}\n\nTotal revenue this quarter.\n\n- North\n- South\n";
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(0).attrs.optional, " {.card title=\"Q4 revenue\"}");
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.equal(editText(source, "Revenue", "Income"),
    "### Income {.card title=\"Q4 revenue\"}\n\nTotal revenue this quarter.\n\n- North\n- South\n");
  assert.equal(editText(source, "Total revenue", "Gross revenue"),
    source.replace("Total revenue", "Gross revenue"));
  assert.equal(editText(source, "South", "Central"), source.replace("South", "Central"));
});

test("card body inline markup edits keep the surrounding emphasis syntax", () => {
  const source = "### Sales {.card}\n\nThe **north** region grew *fast*.\n";
  assert.equal(serialize(schema.nodeFromJSON(parse(source, "quarto")).toJSON(), "quarto"), source);
  assert.equal(editText(source, "north", "south"), source.replace("north", "south"));
});

test("card cell keeps its options exact while the heading and following prose are edited", () => {
  const cell = "```{python}\n#| title: \"Totals\"\nprint(total)\n```";
  const source = `### Sales {.card}\n\n${cell}\n\nClosing note.\n`;
  assert.equal(serialize(schema.nodeFromJSON(parse(source, "quarto")).toJSON(), "quarto"), source);
  const headingChanged = editText(source, "Sales", "Revenue");
  assert.equal(headingChanged, source.replace("Sales", "Revenue"));
  const noteChanged = editText(headingChanged, "Closing note.", "Final note.");
  assert.equal(noteChanged, headingChanged.replace("Closing note.", "Final note."));
  assert.ok(noteChanged.includes(cell), "cell source is unchanged");
});

test("shortcode in a card body stays exact while nearby prose is editable", () => {
  const source = "### Sales {.card}\n\n{{< var total >}} sold this week.\n\nNearby prose.\n";
  assert.equal(serialize(schema.nodeFromJSON(parse(source, "quarto")).toJSON(), "quarto"), source);
  const changed = editText(source, "Nearby prose.", "Other prose.");
  assert.equal(changed, source.replace("Nearby prose.", "Other prose."));
  assert.ok(changed.includes("{{< var total >}} sold this week."));
});

test("raw fenced div in a card body stays exact while prose after it is editable", () => {
  const raw = "::: {.aside}\nKeep this exact.\n:::";
  const source = `### Sales {.card}\n\n${raw}\n\nEditable after.\n`;
  assert.equal(serialize(schema.nodeFromJSON(parse(source, "quarto")).toJSON(), "quarto"), source);
  assert.equal(blockNames(source)[1], "raw_block");
  const changed = editText(source, "Editable after.", "Editable later.");
  assert.equal(changed, source.replace("Editable after.", "Editable later."));
  assert.ok(changed.includes(raw));
});

const CARD = `::: {.card title="Totals"}

Body prose with *markup*.

Second paragraph here.

- a list
- another item

:::
`;

function cardOf(source) {
  const card = schema.nodeFromJSON(parse(source, "quarto")).child(0);
  assert.equal(card.type.name, "container");
  assert.equal(card.attrs.environment, "quarto-card");
  return card;
}

function childNames(node) {
  const names = [];
  node.forEach(child => names.push(child.type.name));
  return names;
}

function roundTrips(source) {
  const json = schema.nodeFromJSON(parse(source, "quarto")).toJSON();
  assert.equal(serialize(json, "quarto"), source);
  // Without the document snapshot, each block has to return its own source.
  assert.equal(serialize({ ...json, attrs: { ...json.attrs, original: null } }, "quarto"), source);
}

test("card div body is an editable container and round-trips exactly", () => {
  assert.deepEqual(childNames(cardOf(CARD)), ["paragraph", "paragraph", "bullet_list"]);
  roundTrips(CARD);
  roundTrips(CARD.replaceAll("\n", "\r\n"));
});

test("card div edits change only the edited body range", () => {
  for (const [from, to] of [
    ["Body prose", "Card prose"],
    ["markup", "emphasis"],
    ["Second paragraph", "Next paragraph"],
    ["a list", "the list"],
    ["another item", "a final item"],
  ]) {
    const changed = editText(CARD, from, to);
    assert.equal(changed, CARD.replace(from, to));
    assert.deepEqual(childNames(cardOf(changed)), ["paragraph", "paragraph", "bullet_list"]);
    assert.equal(editText(changed, to, from), CARD);
  }
});

test("serializing an edited card div keeps the fences, attributes and blank lines", () => {
  const doc = schema.nodeFromJSON(parse(CARD, "quarto"));
  let at = null;
  doc.descendants((node, pos) => {
    if (node.isText && node.text.startsWith("Second")) at = pos;
  });
  const state = EditorState.create({ schema, doc });
  const edited = state.apply(state.tr.insertText("Next", at, at + "Second".length)).doc;
  assert.equal(serialize(edited.toJSON(), "quarto"), CARD.replace("Second", "Next"));
});

test("text shared by the card title and body is edited in the body only", () => {
  const source = `::: {.card title="Totals"}\nTotals\n:::\n`;
  assert.equal(editText(source, "Totals", "Sums"), `::: {.card title="Totals"}\nSums\n:::\n`);
});

test("card div accepts an id, further classes and well-formed attributes", () => {
  for (const attrs of [
    ".card",
    "#sales .card",
    ".card .bg-light",
    `#fig-sales .card .flow width=50% title='Q4 "net" revenue'`,
    `.card title="A \\"quoted\\" title" height=2in`,
  ]) {
    const source = `::: {${attrs}}\nBody stays.\n:::\n`;
    cardOf(source);
    roundTrips(source);
    assert.equal(editText(source, "Body stays", "Body changes"), source.replace("Body stays", "Body changes"));
  }
});

test("known div nested in a card div is editable", () => {
  const source = `:::: {.card title="Plan"}\nBefore text.\n\n::: {.callout-note}\nNote text.\n:::\n\n::: {.column-margin}\nMargin text.\n:::\n\nAfter text.\n::::\n`;
  assert.deepEqual(childNames(cardOf(source)), ["paragraph", "container", "container", "paragraph"]);
  roundTrips(source);
  for (const name of ["Before", "Note", "Margin", "After"]) {
    assert.equal(editText(source, `${name} text`, `${name} words`), source.replace(`${name} text`, `${name} words`));
  }
});

test("card div nested in a card div is editable with equal fences", () => {
  const source = `::: {.card title="Outer"}\nOuter text.\n\n::: {.card title="Inner"}\nInner text.\n:::\n:::\n`;
  assert.deepEqual(childNames(cardOf(source)), ["paragraph", "container"]);
  roundTrips(source);
  assert.equal(editText(source, "Outer text", "Wide text"), source.replace("Outer text", "Wide text"));
  assert.equal(editText(source, "Inner text", "Small text"), source.replace("Inner text", "Small text"));
});

test("unknown div, code cell and shortcode stay exact in a card div beside editable prose", () => {
  const source = `::: {.card title="Totals"}\nBefore text.\n\n::: {.aside}\nKeep this exact.\n:::\n\n\`\`\`{python}\n#| title: "Totals"\nprint(total)\n\`\`\`\n\n{{< var total >}} sold this week.\n\nAfter text.\n:::\n`;
  assert.deepEqual(childNames(cardOf(source)), ["paragraph", "raw_block", "quarto_cell", "paragraph", "paragraph"]);
  roundTrips(source);
  for (const [from, to] of [["Before text", "Earlier text"], ["sold this week", "sold today"], ["After text", "Later text"]]) {
    assert.equal(editText(source, from, to), source.replace(from, to));
  }
});

test("prose on the line after a closed card div stays outside it", () => {
  const source = `::: {.card}\nBody text.\n:::\nOutside text.\n`;
  assert.deepEqual(blockNames(source), ["container", "paragraph"]);
  roundTrips(source);
  assert.equal(editText(source, "Outside text", "Later text"), source.replace("Outside text", "Later text"));
});

test("malformed card divs fall back to exact source", () => {
  for (const source of [
    `::: {.card title="Revenue"}\nBody stays.\n`,
    `::: {.card title="Revenue}\nBody stays.\n:::\n`,
    `::: {.card title="Q4 revenue}\nBody stays.\n:::\n`,
    `::: {.card title='Revenue}\nBody stays.\n:::\n`,
    `::: {.card title=}\nBody stays.\n:::\n`,
    `::: {.card loose}\nBody stays.\n:::\n`,
    `::: {.card title="Revenue"}\n:::\n`,
    `::: {.card title="Revenue"}\n\n:::\n`,
    `::: {.card title="Revenue"}\nBody stays.\n::: trailing\n`,
  ]) {
    assert.deepEqual(blockNames(source), ["raw_block"], source);
    roundTrips(source);
  }
});

test("divs without the card class keep their raw fallback", () => {
  for (const attrs of [".cards", ".aside", `title="card"`, "#card"]) {
    const source = `::: {${attrs}}\nBody stays.\n:::\n`;
    assert.deepEqual(blockNames(source), ["raw_block"], source);
    roundTrips(source);
  }
});

test("the Totals cell option is not prose and stays exact when the heading changes", () => {
  const cell = "```{python}\n#| title: \"Totals\"\nprint(total)\n```\n";
  const source = `### Sales {.card}\n\n${cell}`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  assert.equal(doc.child(1).type.name, "quarto_cell");
  assert.equal(doc.child(1).childCount, 0);
  assert.equal(doc.child(1).attrs.optionSource, "#| title: \"Totals\"\n");
  assert.equal(doc.textContent.includes("Totals"), false);
  assert.equal(editText(source, "Sales", "Revenue"), `### Revenue {.card}\n\n${cell}`);
});

test("malformed card attributes keep the heading as exact literal source", () => {
  const source = "### Sales {.card title=\"x\n\nBody stays.\n";
  assert.doesNotThrow(() => parse(source, "quarto"));
  assert.equal(serialize(schema.nodeFromJSON(parse(source, "quarto")).toJSON(), "quarto"), source);
  assert.equal(editText(source, "Body stays.", "Body edited."), source.replace("Body stays.", "Body edited."));
});
