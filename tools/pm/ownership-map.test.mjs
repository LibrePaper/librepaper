import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { parse, parseWithOwnership, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { countMappedOwnership } from "../../web/src/lib/prosemirror/ownership.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const unicode = "😀 Café 👩🏽‍🔬 שלום\ttab";
const comments = {
  latex: "% hidden comment\n",
  typst: "// hidden comment\n",
  markdown: "<!-- hidden comment -->\n",
  quarto: "<!-- hidden comment -->\n",
};
const rich = {
  latex: String.raw`Same repeated prose. Before \textbf{Alpha \emph{Beta} tail} \cite{key}\unknown{value} after.`,
  typst: "Same repeated prose. Before *Alpha _Beta_ tail* @key #unknown(1) after.",
  markdown: "Same repeated prose. Before **Alpha _Beta_ tail** [@key] `code` after.",
  quarto: "Same repeated prose. Before **Alpha _Beta_ tail** [@key] {{< meta title >}} after.",
};
const escapes = {
  latex: String.raw`A \& B \% C \{value\} same same.`,
  typst: String.raw`A \# B \* C \[value\] same same.`,
  markdown: String.raw`A \* B &amp; C \[value\] same same.`,
  quarto: String.raw`A \* B &amp; C \[value\] same same.`,
};
const nested = {
  latex: String.raw`\begin{quote}
Nested \textbf{marked prose} same same.
\end{quote}`,
  typst: "#quote(block: true)[Nested *marked prose* same same.]",
  markdown: "> Nested **marked prose** same same.",
  quarto: "::: {#thm-bound}\n\nNested **marked prose** same same.\n\n:::",
};
const tables = {
  latex: String.raw`\begin{tabular}{ll}
Cellword&Value\\
Other&Two\\
\end{tabular}`,
  typst: "#table(columns: 2, [Cellword], [Value], [Other], [Two])",
  markdown: "|Cellword|Value|\n|---|---|\n|Other|Two|",
  quarto: "|Cellword|Value|\n|---|---|\n|Other|Two|",
};
const wrap = (format, body) => format === "latex"
  ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`
  : format === "quarto" ? `---\ntitle: Ownership map\n---\n\n${body}\n` : body + "\n";
const blockSummary = map => map.blocks.map(block => ({
  from: block.from, to: block.to, start: block.start, end: block.end,
  projectedStart: block.projectedStart, projectedEnd: block.projectedEnd,
  type: block.node.type.name, text: block.node.textContent,
}));

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  const inlineComment = format === "latex" ? "Alpha% hidden\nBeta."
    : format === "typst" ? "Alpha/* hidden */Beta." : "Alpha<!-- hidden -->Beta.";
  for (const [name, body] of [
    ["repeats, nested marks and native atoms", `${rich[format]}\n\n${comments[format]}\nSame repeated prose.\n\n${rich[format]}`],
    ["escaped punctuation, entities and Unicode", `${escapes[format]}\n\n${comments[format]}\n${unicode}\n\n${escapes[format]}`],
    ["inline hidden comment boundaries", `${inlineComment}\n\nVisible ordinary prose.`],
    ["nested block paragraph", nested[format]],
    ["literal table cells", tables[format]],
  ]) {
    for (const eol of ["\n", "\r\n"]) {
      test(`${format}: ownership map ${name} ${eol.length === 2 ? "CRLF" : "LF"}`, () => {
        const source = wrap(format, body).replaceAll("\n", eol);
        const parsed = parseWithOwnership(source, format);
        const doc = schema.nodeFromJSON(parsed.doc);
        const legacyDoc = schema.nodeFromJSON(parse(source, format));
        assert.equal(JSON.stringify(doc.toJSON()), JSON.stringify(legacyDoc.toJSON()));
        assert.equal(serialize(doc.toJSON(), format), source);
        const oldMap = createPositionMap(legacyDoc, source, format);
        const walks = [];
        const owned = createPositionMap(doc, source, format, (...args) => walks.push(args));
        const ownedCount = countMappedOwnership(parsed.doc, doc, parsed.ownershipOf, walks);
        assert.equal(Number.isInteger(ownedCount), true, "diagnostic count must be explicit");
        assert.equal(ownedCount > 0, true, "fixture must prove matching parser descriptors against successful production mapping");
        assert.equal(JSON.stringify(blockSummary(owned)), JSON.stringify(blockSummary(oldMap)), "block source ownership remains unchanged");
        assert.equal(JSON.stringify(owned.spans || []), JSON.stringify(oldMap.spans || []), "native/projected comment spans remain exact");
        for (let offset = 0; offset <= source.length; offset++) {
          for (const assoc of [-1, 1]) {
            assert.equal(owned.toVisual(offset, assoc), oldMap.toVisual(offset, assoc), `${format}/${name}: source ${offset}, assoc ${assoc}`);
            assert.equal(owned.toVisualCaret(offset, assoc), oldMap.toVisualCaret(offset, assoc), `${format}/${name}: caret ${offset}, assoc ${assoc}`);
          }
        }
        for (let pos = 0; pos <= doc.content.size; pos++) {
          for (const assoc of [-1, 1]) {
            assert.equal(owned.toSource(pos, assoc), oldMap.toSource(pos, assoc), `${format}/${name}: visual ${pos}, assoc ${assoc}`);
          }
        }
        assert.equal(owned.toVisual(Infinity), oldMap.toVisual(Infinity));
        assert.equal(owned.toSource(NaN), oldMap.toSource(NaN));
      });
    }
  }
}


test("Typst atom suffix keeps the semicolon inside both associated atom edges", () => {
  const source = 'Before stays.\n\n#let word = "cat"\nThe plural is #word;s here.\n\nAfter stays.\n';
  const parsed = parseWithOwnership(source, "typst");
  const doc = schema.nodeFromJSON(parsed.doc);
  const legacy = createPositionMap(doc, source, "typst");
  const walks = [];
  const owned = createPositionMap(doc, source, "typst", (...args) => walks.push(args));
  const ownedCount = countMappedOwnership(parsed.doc, doc, parsed.ownershipOf, walks);
  assert.equal(ownedCount > 0, true);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(owned.toSource(33, -1), 53);
  for (const assoc of [-1, 1]) {
    for (let pos = 0; pos <= doc.content.size; pos++) assert.equal(owned.toSource(pos, assoc), legacy.toSource(pos, assoc));
    for (let offset = 0; offset <= source.length; offset++) {
      assert.equal(owned.toVisual(offset, assoc), legacy.toVisual(offset, assoc));
      assert.equal(owned.toVisualCaret(offset, assoc), legacy.toVisualCaret(offset, assoc));
    }
  }
});

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const mutation of ["same-width text", "mark delimiters"]) {
    test(`${format}: stale ownership rejects differing live ${mutation}`, () => {
      const source = format === "latex" ? String.raw`Before \textbf{Alpha} after.`
        : format === "typst" ? "Before *Alpha* after." : "Before **Alpha** after.";
      const parsed = parseWithOwnership(source, format);
      const json = JSON.parse(JSON.stringify(parsed.doc));
      let changed = false;
      const visit = node => {
        if (node.type === "text" && node.text === "Alpha") {
          if (mutation === "same-width text") node.text = "Omega";
          else {
            const mark = node.marks.find(mark => mark.type === "strong");
            mark.attrs = { ...mark.attrs,
              sourceOpen: format === "latex" ? String.raw`\textit{` : format === "typst" ? "_" : "__",
              sourceClose: format === "latex" ? "}" : format === "typst" ? "_" : "__" };
          }
          changed = true;
        }
        for (const child of node.content || []) visit(child);
      };
      visit(json);
      assert.equal(changed, true, "fixture must mutate an actual marked text node");
      const doc = schema.nodeFromJSON(json);
      const live = createPositionMap(doc, source, format);
      const walks = [];
      const owned = createPositionMap(doc, source, format, (...args) => walks.push(args));
      const ownedCount = countMappedOwnership(parsed.doc, doc, parsed.ownershipOf, walks);
      assert.equal(ownedCount, 0, "mismatched live content must not count as matching provenance");
      for (const assoc of [-1, 1]) {
        for (let offset = 0; offset <= source.length; offset++) {
          assert.equal(owned.toVisual(offset, assoc), live.toVisual(offset, assoc), `source ${offset}/${assoc}`);
          assert.equal(owned.toVisualCaret(offset, assoc), live.toVisualCaret(offset, assoc), `caret ${offset}/${assoc}`);
        }
        for (let position = 0; position <= doc.content.size; position++) {
          assert.equal(owned.toSource(position, assoc), live.toSource(position, assoc), `visual ${position}/${assoc}`);
        }
      }
    });
  }
}
