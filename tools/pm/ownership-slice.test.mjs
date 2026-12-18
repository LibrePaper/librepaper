import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { parse, parseInlineOwnership, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { projectComments } from "../../web/src/lib/prosemirror-shared/comments.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const fixtures = [
  { format: 'latex', source: String.raw`Start \textbf{Alpha \emph{Beta}} same \emph{same} end.`, text: ['Start', 'Alpha', 'Beta', 'same', 'end.'], hidden: [String.raw`\textbf{`, String.raw`\emph{`] },
  { format: 'typst', source: 'Start *Alpha _Beta_* same _same_ end.', text: ['Start', 'Alpha', 'Beta', 'same', 'end.'], hidden: ['*', '_'] },
  ...['markdown', 'quarto'].map(format => ({ format, source: 'Start **Alpha _Beta_ tail** same *same* end.', text: ['Start', 'Alpha', 'Beta', 'same', 'end.'], hidden: ['**', '_'] })),
  { format: 'latex', source: String.raw`A \& B \cite{key}\unknown{x} tail.`, text: ['A', 'B', 'tail.'], atoms: [String.raw`\&`, String.raw`\cite{key}`, String.raw`\unknown{x}`] },
  { format: 'typst', source: 'A \\# B @key #unknown(1) tail.', text: ['A', 'B', 'tail.'], atoms: ['\\#', '@key', '#unknown(1)'] },
  ...['markdown', 'quarto'].map(format => ({ format, source: 'A \\* B [@key] `code` tail.', text: ['A', 'B', 'tail.'], atoms: ['[@key]', '`code`'] })),
  { format: 'quarto', source: 'A {{< meta title >}}{{< var name >}} tail.', text: ['A', 'tail.'], atoms: ['{{< meta title >}}', '{{< var name >}}'] },
  ...['latex', 'typst', 'markdown', 'quarto'].map(format => ({ format, source: '😀 Café שלום same same end.', text: ['😀', 'Café', 'שלום', 'same', 'end.'] })),
  { format: 'latex', source: 'Alpha% hidden\nBeta.', text: ['Alpha', 'Beta.'] },
  { format: 'typst', source: 'Alpha/* hidden */Beta.', text: ['Alpha', 'Beta.'] },
  ...['markdown', 'quarto'].map(format => ({ format, source: 'Alpha<!-- hidden -->Beta.', text: ['Alpha', 'Beta.'] })),
];

for (const [index, fixture] of fixtures.entries()) {
  test(`ownership migration oracle ${fixture.format} case ${index}`, () => {
    const projection = projectComments(fixture.source, fixture.format);
    const source = projection.text;
    const result = parseInlineOwnership(source, fixture.format);
    assert.equal(result.sourceLength, source.length, 'ownership records use UTF-16 source length');
    const inline = schema.nodes.paragraph.create(null, result.content.map(node => schema.nodeFromJSON(node)));
    assert.equal(result.visualLength, inline.content.size, 'visual length agrees with actual PM content');
    const doc = schema.nodeFromJSON(parse(fixture.source, fixture.format));
    assert.equal(doc.childCount, 1);
    assert.equal(inline.content.eq(doc.firstChild.content), true, 'new ownership content agrees with existing parser');
    const map = createPositionMap(doc, fixture.source, fixture.format);
    let nativeEnd = 0, visualEnd = 0;
    for (const run of result.runs) {
      assert.equal(run.sourceFrom, nativeEnd, 'ownership runs partition native input without gaps or overlap');
      assert.equal(run.visualFrom, visualEnd, 'ownership runs partition visual input without gaps or overlap');
      nativeEnd = run.sourceTo;
      visualEnd = run.visualTo;
      const label = `${run.kind} source ${run.sourceFrom}:${run.sourceTo}, visual ${run.visualFrom}:${run.visualTo}`;
      assert.equal(Number.isInteger(run.sourceFrom) && Number.isInteger(run.sourceTo) && run.sourceFrom >= 0 && run.sourceTo <= source.length && run.sourceTo >= run.sourceFrom, true, label);
      assert.equal(Number.isInteger(run.visualFrom) && Number.isInteger(run.visualTo) && run.visualFrom >= 0 && run.visualTo <= result.visualLength && run.visualTo >= run.visualFrom, true, label);
      if (run.kind === 'hidden') assert.equal(run.visualFrom, run.visualTo, label);
    }
    assert.equal(nativeEnd, source.length, 'native partition reaches the end');
    assert.equal(visualEnd, result.visualLength, 'visual partition reaches the end');
    if ((fixture.format === 'markdown' || fixture.format === 'quarto') && source.includes('**Alpha _Beta_ tail**')) {
      let marks = [];
      inline.descendants(node => { if (node.isText && node.text.includes('Beta')) marks = node.marks.map(mark => mark.type.name); });
      assert.equal(marks.includes('strong') && marks.includes('em'), true, 'nested alternate delimiters produce both marks on Beta');
    }
    // Expected ranges come from literal authored tokens, independently of the
    // production map. Check every repeated occurrence, including UTF-16 spans.
    for (const needle of fixture.text || []) {
      let covered = 0;
      for (let from = source.indexOf(needle); from >= 0; from = source.indexOf(needle, from + needle.length)) {
        covered++;
        const to = from + needle.length;
        const run = result.runs.find(run => run.kind === 'text' && run.sourceFrom <= from && run.sourceTo >= to);
        assert.equal(Boolean(run), true, `literal token at ${from}:${to} must have proven text ownership, not opaque fallback`);
        assert.equal(run.sourceTo - run.sourceFrom, run.visualTo - run.visualFrom, 'literal token uses an exact linear ownership slice');
        const visualFrom = run.visualFrom + from - run.sourceFrom;
        const visualTo = visualFrom + needle.length;
        assert.equal(inline.textBetween(visualFrom, visualTo, ''), needle);
        assert.equal(map.toVisual(projection.toNative(from, 1), 1), visualFrom + 1, 'independent token start agrees with legacy map');
        assert.equal(map.toVisual(projection.toNative(to, -1), -1), visualTo + 1, 'independent token end agrees with legacy map');
      }
      assert.equal(covered > 0, true, `literal needle ${JSON.stringify(needle)} has nonzero independent source coverage`);
    }
    for (const atom of fixture.atoms || []) {
      const from = source.indexOf(atom), to = from + atom.length;
      assert.equal(from >= 0, true);
      const run = result.runs.find(run => run.kind === 'atom' && run.sourceFrom === from && run.sourceTo === to);
      assert.equal(Boolean(run), true, `native object ${from}:${to} requires an exact atom owner`);
      assert.equal(run.visualTo - run.visualFrom, 1);
    }
    for (const delimiter of fixture.hidden || []) {
      assert.equal(result.runs.some(run => run.kind === 'hidden' && source.slice(run.sourceFrom, run.sourceTo).includes(delimiter)), true, 'wrapper delimiters require hidden ownership');
    }
  });
}

for (const format of ['markdown', 'quarto']) {
  test(`${format}: legacy triple-star spelling remains literal rather than invented nesting`, () => {
    const source = '**Alpha *Beta***';
    const result = parseInlineOwnership(source, format);
    const inline = schema.nodes.paragraph.create(null, result.content.map(node => schema.nodeFromJSON(node)));
    const legacy = schema.nodeFromJSON(parse(source, format));
    assert.equal(inline.content.eq(legacy.firstChild.content), true);
    assert.equal(inline.textContent, source);
    let marked = false;
    inline.descendants(node => { if (node.marks.length) marked = true; });
    assert.equal(marked, false);
  });
}
