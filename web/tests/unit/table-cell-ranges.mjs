import assert from 'node:assert/strict';
import test from 'node:test';
import { table as latex } from '../../src/lib/visual-markup/languages/latex/table.ts';
import { table as typst } from '../../src/lib/visual-markup/languages/typst/table.ts';
import { table as markdown } from '../../src/lib/visual-markup/languages/markdown/table.ts';
import { table as org } from '../../src/lib/visual-markup/languages/org/table.ts';

const cases = [
  {
    name: 'LaTeX',
    adapter: latex,
    source: '\\begin{tabular}{cc}\nA & B \\\\\nC & D\n\\end{tabular}',
    token(source) {
      return {
        kind: 'table', name: 'tabular', from: 0, to: source.length,
        body: { from: source.indexOf('\n') + 1, to: source.lastIndexOf('\n\\end') },
      };
    },
  },
  {
    name: 'Typst',
    adapter: typst,
    source: '#table(columns: 2, [A], [B], [C], [D])',
    token(source) {
      return {
        kind: 'table', name: 'table', from: 0, to: source.length,
        body: { from: source.indexOf('(') + 1, to: source.lastIndexOf(')') },
      };
    },
  },
  {
    name: 'Markdown',
    adapter: markdown,
    source: '| A | B |\n| --- | --- |\n| C | D |',
    token(source) { return { kind: 'container', name: 'mdtable', from: 0, to: source.length }; },
  },
  {
    name: 'Quarto',
    adapter: markdown,
    source: '| A | B |\n| --- | --- |\n| C | D |',
    token(source) { return { kind: 'container', name: 'mdtable', from: 0, to: source.length }; },
  },
  {
    name: 'Org',
    adapter: org,
    source: '| A | B |\n|---+---|\n| C | D |',
    token(source) { return { kind: 'container', name: 'mdtable', from: 0, to: source.length }; },
  },
];

for (const { name, adapter, source, token } of cases) {
  test(`${name} table ranges map rendered row and column to cell text`, () => {
    const ranges = adapter.ranges(source, token(source));
    assert.deepEqual(ranges.map(row => row.map(cell => source.slice(cell.from, cell.to).trim())), [
      ['A', 'B'],
      ['C', 'D'],
    ]);
  });
}
