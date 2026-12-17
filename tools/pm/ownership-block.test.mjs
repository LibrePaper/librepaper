import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { parse, parseWithOwnership, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const formats = ["latex", "typst", "markdown", "quarto"];
const comment = format => format === "latex" ? "% hidden source comment" : format === "typst" ? "// hidden source comment" : "<!-- hidden source comment -->";
const nested = {
  latex: "\\begin{quote}\nNested prose.\n\\end{quote}",
  typst: "#quote(block: true)[Nested prose.]",
  markdown: "> Nested prose.",
  quarto: "::: {#thm-bound}\n\nNested prose.\n\n:::",
};
const tables = {
  latex: "\\begin{tabular}{ll}\nCellword&Value\\\\\nOther&Two\\\\\n\\end{tabular}",
  typst: "#table(columns: 2, [Cellword], [Value], [Other], [Two])",
  markdown: "|Cellword|Value|\n|---|---|\n|Other|Two|",
  quarto: "|Cellword|Value|\n|---|---|\n|Other|Two|",
};
const mixed = {
  latex: { input: String.raw`Before \emph{Markedword} \unknown{object} after.`, atom: String.raw`\unknown{object}` },
  typst: { input: "Before _Markedword_ #unknown(1) after.", atom: "#unknown(1)" },
  markdown: { input: "Before *Markedword* `code` after.", atom: "`code`" },
  quarto: { input: "Before *Markedword* {{< meta title >}} after.", atom: "{{< meta title >}}" },
};

// Retain the parser's actual JSON nodes for ownership lookup. Compute only PM
// structural positions here; expected source positions come from fixture text.
function paragraphs(json) {
  const out = [];
  const visit = (node, pos, root = false) => {
    if (node.type === "paragraph") out.push({ node, pos, text: schema.nodeFromJSON(node).textContent });
    let childPos = root ? 0 : pos + 1;
    for (const child of node.content || []) {
      visit(child, childPos);
      childPos += schema.nodeFromJSON(child).nodeSize;
    }
  };
  visit(json, 0, true);
  return out;
}

for (const format of formats) {
  const repeated = `Repeated prose.\n\n${comment(format)}\n\nRepeated prose.`;
  for (const fixture of [
    { name: "second repeated paragraph after hidden commentary", source: repeated, input: "Repeated prose.", words: ["Repeated", "prose."], occurrence: 1 },
    { name: "nested authored paragraph", source: nested[format], input: "Nested prose.", words: ["Nested", "prose."] },
    { name: "literal table cell", source: tables[format], input: "Cellword", words: ["Cellword"] },
    { name: "inline atom and emphasis", source: mixed[format].input, input: mixed[format].input, words: ["Before", "Markedword", "after."], atom: mixed[format].atom },
  ]) {
    test(`${format}: full-parser ownership for ${fixture.name}`, () => {
      const result = parseWithOwnership(fixture.source, format);
      assert.equal(typeof result.ownershipOf, "function", "parser must expose its emitted ownership lookup");
      const actual = schema.nodeFromJSON(result.doc);
      const legacy = schema.nodeFromJSON(parse(fixture.source, format));
      assert.equal(JSON.stringify(actual.toJSON()), JSON.stringify(legacy.toJSON()), "experimental full parser preserves production document");
      const candidates = paragraphs(result.doc).filter(item => item.text.includes(fixture.words[0]));
      const selected = candidates[fixture.occurrence || 0];
      assert.equal(Boolean(selected), true, "required authored paragraph/cell exists");
      const ownership = result.ownershipOf(selected.node);
      assert.equal(Boolean(ownership), true, "required emitted inline content must have provenance; unsupported is a failure");
      assert.equal(result.ownershipOf(selected.node.content) === ownership, true, "node and original inline array have the same ownership");
      assert.equal(ownership.sourceLength, fixture.input.length);
      const paragraph = actual.nodeAt(selected.pos);
      assert.equal(ownership.visualLength, paragraph.content.size);
      const map = createPositionMap(legacy, fixture.source, format);
      const nativeStart = fixture.occurrence ? fixture.source.lastIndexOf(fixture.input) : fixture.source.indexOf(fixture.input);
      assert.equal(nativeStart >= 0, true, "independent fixture input is literal native source");
      let sourceEnd = 0, visualEnd = 0;
      for (const run of ownership.runs) {
        assert.equal(run.sourceFrom, sourceEnd, "inline source partition has no gaps or overlap");
        assert.equal(run.visualFrom, visualEnd, "inline visual partition has no gaps or overlap");
        assert.equal(run.sourceTo >= run.sourceFrom && run.sourceTo <= fixture.input.length, true);
        assert.equal(run.visualTo >= run.visualFrom && run.visualTo <= paragraph.content.size, true);
        sourceEnd = run.sourceTo;
        visualEnd = run.visualTo;
      }
      assert.equal(sourceEnd, fixture.input.length);
      assert.equal(visualEnd, paragraph.content.size);
      for (const word of fixture.words) {
        const from = fixture.input.indexOf(word), to = from + word.length;
        assert.equal(from >= 0, true);
        const run = ownership.runs.find(run => run.kind === "text" && run.sourceFrom <= from && run.sourceTo >= to);
        assert.equal(Boolean(run), true, `${word}: literal authored text needs exact ownership`);
        const visualFrom = selected.pos + 1 + run.visualFrom + from - run.sourceFrom;
        const visualTo = visualFrom + word.length;
        assert.equal(actual.textBetween(visualFrom, visualTo, ""), word);
        assert.equal(map.toVisual(nativeStart + from, 1), visualFrom, "native start agrees with old position map");
        assert.equal(map.toVisual(nativeStart + to, -1), visualTo, "native end agrees with old position map");
      }
      if (fixture.atom) {
        const from = fixture.input.indexOf(fixture.atom);
        const owner = ownership.runs.find(run => run.kind === "atom" && run.sourceFrom === from && run.sourceTo === from + fixture.atom.length);
        assert.equal(Boolean(owner), true, "native atom has a complete exact owner");
        assert.equal(owner.visualTo - owner.visualFrom, 1);
        assert.equal(ownership.runs.some(run => run.kind === "hidden"), true, "emphasis delimiters are hidden owners");
      }
    });
  }
}
