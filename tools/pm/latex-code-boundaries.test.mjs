import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { latexCodeBoundary } from "../../web/src/lib/prosemirror/latex-code-boundaries.js";

for (const program of [
  String.raw`\ExplSyntaxOn
\tl_new:N \labname
\tl_set:Nn \labname { Lab~A }
\tl_use:N \labname
\ExplSyntaxOff`,
  String.raw`\ExplSyntaxOn
\cs_new:Npn \emphtitle #1 { \textsc{#1} }
\ExplSyntaxOff`,
  String.raw`\begingroup
\catcode` + '`' + String.raw`\~=12
Use the symbol ~ literally here.
\endgroup`,
  String.raw`\ifnum\rowcount>2 Three or more rows.\else Fewer rows.\fi`,
  String.raw`\futurelet\nextone\checknext Some text here.`,
  String.raw`\expandafter\def\csname site-name\endcsname{Riverside Field Station}`,
  String.raw`\rowcount=3`,
]) test(`program stays one exact source object: ${program.slice(0, 30)}`, () => {
  const source = `Before stays.\n\n${program}\n\nAfter stays.\n`;
  const doc = parse(source, "latex");
  const objects = [];
  const walk = node => {
    if (node.type === "raw_block") objects.push(node.attrs.value.trim());
    for (const child of node.content || []) walk(child);
  };
  walk(doc);
  assert.equal(objects.includes(program), true);
  assert.equal(serialize(doc, "latex"), source);
});

test("nested conditions and commented boundary commands stay inside program", () => {
  const program = String.raw`\ifnum\x>1
% \fi
\ifx\a\b yes\else no\fi
\fi`;
  assert.equal(latexCodeBoundary(`${program}\nAfter`, 0), program.length + 1);
});
