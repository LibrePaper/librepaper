import type { TableAdapter } from './language';
import { cellAt, formatPipeTable, parsePipeTable, pipeBlock, tableLines } from '../../pipe-tables.js';

type Row = { kind: 'cells'; cells: string[] } | { kind: 'rule'; align?: Array<'left' | 'center' | 'right' | null> };

// A Markdown table token can include a caption. Edit the table block and
// preserve surrounding text.
export const markdownPipeTable: TableAdapter = {
  ranges(source, token) {
    const block = pipeBlock(source.slice(token.from, token.to));
    if (!block) return [];
    const base = token.from + block.from;
    return tableLines(block.text).filter(line => !line.rule).map((line, row) =>
      line.cells.map((cell, col) => ({ from: base + cell.from, to: base + cell.to, row, column: col }))
    );
  },
  parse(source, token) {
    const block = pipeBlock(source.slice(token.from, token.to));
    if (!block) return [];
    return parsePipeTable(block.text).rows.flatMap(row => (row.kind === 'cells' ? [row.cells] : []));
  },
  locate(source, token, pos) {
    const block = pipeBlock(source.slice(token.from, token.to));
    if (!block) return null;
    const rel = pos - token.from - block.from;
    if (rel < 0 || rel > block.text.length) return null;
    const at = cellAt(block.text, rel);
    if (!at) return null;
    // The row index counts cells rows only, as parse does.
    const row = tableLines(block.text).slice(0, at.row).filter(line => !line.rule).length;
    return { row, col: at.col };
  },
  serialize(cells, token, text) {
    const block = pipeBlock(text);
    if (!block || !cells.length) return text;
    const { rows: original, indent } = parsePipeTable(block.text);

    // Preserve column alignment in the separator under the header.
    const rule = original.find(row => row.kind === 'rule' && row.align) as Extract<Row, { kind: 'rule' }> | undefined;
    const rows: Row[] = [
      { kind: 'cells', cells: cells[0] },
      { kind: 'rule', align: rule?.align },
      ...cells.slice(1).map(row => ({ kind: 'cells' as const, cells: row }))
    ];

    const formatted = formatPipeTable(rows, 'markdown', indent);
    return text.slice(0, block.from) + formatted + text.slice(block.to);
  }
};
