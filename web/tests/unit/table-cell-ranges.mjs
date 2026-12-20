import assert from 'node:assert/strict';
import test from 'node:test';
import { table as markdown } from '../../src/lib/visual-markup/languages/markdown/table.ts';

const cases = [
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
