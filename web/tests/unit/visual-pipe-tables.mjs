import assert from "node:assert/strict";
import { cellAt, formatPipeTable, parsePipeTable, pipeBlock } from "../../src/lib/pipe-tables.js";
import { walk } from "../../src/lib/visual-markup/core/tokens.ts";
import { tokenizeMarkdown } from "../../src/lib/visual-markup/languages/markdown/tree.ts";

// The pipe-table tokens of a source, in tokenizer order.
function tablesOf(source) {
  const found = [];
  walk(tokenizeMarkdown(source), token => {
    if (token.name === "mdtable") found.push(token);
  });
  return found;
}

// Markdown: a caption below the table is outside the cells, and the separator keeps its alignment.
{
  const source = "| Name | Qty |\n|:-----|----:|\n| apple | 3 |\n\n: Fruit";
  const [token] = tablesOf(source);
  assert.ok(token, "a Markdown table is an mdtable token");
  const text = source.slice(token.from, token.to);
  const block = pipeBlock(text);
  assert.ok(block, "the pipe table has a source range");
  assert.equal(token.meta.caption, "Fruit");
  assert.equal(text.slice(block.to), "\n\n: Fruit");

  const { rows, indent } = parsePipeTable(block.text);
  assert.deepEqual(rows, [
    { kind: "cells", cells: ["Name", "Qty"] },
    { kind: "rule", align: ["left", "right"] },
    { kind: "cells", cells: ["apple", "3"] },
  ]);
  assert.deepEqual(cellAt(block.text, block.text.indexOf("apple") + 1), { row: 2, col: 0, offset: 1 });

  rows[2].cells[1] = "10";
  const replacement = formatPipeTable(rows, "markdown", indent);
  assert.equal(
    text.slice(0, block.from) + replacement + text.slice(block.to),
    "| Name  | Qty |\n|:------|----:|\n| apple |  10 |\n\n: Fruit"
  );
}
