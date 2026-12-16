import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function findLiteral(doc) {
  let result = null;
  doc.descendants((node, pos) => {
    if (node.type.name === "literal" && !result) result = { node, pos };
  });
  return result;
}

test("LaTeX escaped specials render as literal glyph atoms and retain spelling", () => {
  const source = String.raw`\begin{document}
Research \& Development costs 5\%, $x_1$, and \\ braces \{x\} with \_ and \#.
\end{document}`;
  const json = parse(source, "latex");
  const doc = schema.nodeFromJSON(json);
  doc.check();
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const literal = findLiteral(doc);
  assert.equal(literal.node.attrs.value, "&");
  const map = createPositionMap(doc, source, "latex");
  assert.equal(map.toVisual(source.indexOf(String.raw`\&`)), literal.pos);
  assert.equal(map.toSource(literal.pos), source.indexOf(String.raw`\&`));
});

test("editing adjacent prose preserves escaped LaTeX source bytes", () => {
  const source = String.raw`\begin{document}
Research \& Development is 5\% more, with \$ and \_ symbols.
\end{document}`;
  const json = parse(source, "latex");
  const paragraph = json.content[0];
  const development = paragraph.content.find(node => node.type === "text" && node.text.includes("Development"));
  development.text = development.text.replace("Development", "Engineering");
  assert.equal(serialize(json, "latex"), source.replace("Development", "Engineering"));
});

test("escaped specials inside LaTeX table cells remain mapped and source-preserving", () => {
  const source = String.raw`\begin{document}
\begin{tabular}{ll}
Research \& Development & 42 \\
Sales & 37 \\
\end{tabular}
\end{document}`;
  const json = parse(source, "latex");
  const table = json.content.find(node => node.type === "table");
  assert.ok(table);
  const firstCell = table.content[0].content[0];
  assert.ok(firstCell.content[0].content.some(node => node.type === "literal" && node.attrs.value === "&"));
  assert.equal(serialize(json, "latex"), source);
  firstCell.content[0].content.find(node => node.type === "text" && node.text.includes("Development")).text = " Development Group";
  assert.equal(serialize(json, "latex"), source.replace("Development", "Development Group"));
});
