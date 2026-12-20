import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeReport } from './summary.mjs';

test('writes concise corpus report with missing inputs excluded from judgments', () => {
  const out = mkdtempSync(join(tmpdir(), 'corpus-summary-'));
  try {
    writeReport([
      { path: 'a.tex', format: 'latex', source: { parseMs: 10, editableChars: 80, sourceChars: 100, fields: 3, exact: 2 }, visual: { openMs: 3, typingMs: 4, heapBytes: 1048576 }, preview: { status: 'ok', hasHtml: true, ms: 20 }, comparison: { recall: .8, precision: .9, counts: { visual: { text: 2 } } }, screenshot: 'shots/a.png' },
      { path: 'b.tex', format: 'latex', preview: { status: 'missing-input', diagnostic: 'no input' }, comparison: { recall: 0 } },
      { path: 'c.typst', format: 'typst', preview: { status: 'dependency', diagnostic: 'missing engine' }, error: 'dependency', screenshot: 'shots/c.png' },
    ], out);
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    assert.match(report, /a\.tex/);
    assert.match(report, /\[image\]\(shots\/a\.png\)/);
    assert.match(report, /Visual edit fidelity/);
    assert.match(report, /Median editable characters/);
    assert.match(report, /Lowest recall examples/);
    assert.match(report, /b\.tex/);
    assert.match(report, /missing engine/);
    assert.match(report, /Parse median\/p95 ms/);
    assert.match(report, /Heap median\/p95 MiB/);
    assert.match(report, /text/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
