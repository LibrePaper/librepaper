import assert from "node:assert/strict";
import { tokenizeSource } from "../../src/lib/visual-markup/core/tokenize.ts";
import { walk } from "../../src/lib/visual-markup/core/tokens.ts";
import { markdown } from "../../src/lib/visual-markup/languages/markdown/index.ts";

// The pipe-table tokens of a source, in tokenizer order.
function tablesOf(source) {
  const found = [];
  walk(tokenizeSource(markdown, source), token => {
    if (token.name === "mdtable") found.push(token);
  });
  return found;
}

// Markdown: a caption above the table is outside the cells, and the separator keeps its alignment.
{
  const source = "Table: Fruit\n\n| Name | Qty |\n|:-----|----:|\n| apple | 3 |";
  const [token] = tablesOf(source);
  assert.ok(token, "a Markdown table is an mdtable token");
  assert.deepEqual(markdown.table.parse(source, token), [["Name", "Qty"], ["apple", "3"]]);
  assert.equal(markdown.table.locate(source, token, source.indexOf("apple") + 1).row, 1);
  assert.equal(markdown.table.locate(source, token, source.indexOf("apple") + 1).col, 0);

  const text = source.slice(token.from, token.to);
  const original = "| Name | Qty |\n|:-----|----:|\n| apple | 3 |";
  assert.equal(
    markdown.table.serialize([["Name", "Qty"], ["apple", "10"]], token, text),
    text.replace(original, "| Name  | Qty |\n|:------|----:|\n| apple |  10 |")
  );
}
