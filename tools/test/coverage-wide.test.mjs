import assert from 'node:assert/strict';
import test from 'node:test';
import { compareReports, parseRust, parseWeb, rustTestCounts } from './coverage-wide.mjs';

const identity = path => path;

test('Rust test counts use the parent summary after a subprocess summary', () => {
  const log = [
    'running 5 tests',
    'running 1 test',
    'test result: ok. 1 passed; 0 failed; 0 ignored; 4 filtered out; finished in 0.01s',
    'test result: ok. 4 passed; 0 failed; 1 ignored; 0 filtered out; finished in 0.02s',
  ].join('\n');
  assert.deepEqual(rustTestCounts(log), { passed: 4, ignored: 1 });
});

test('Rust coverage counts mapped lines and ignores sources outside the inventory', () => {
  const coverage = [
    'SF:/__librepaper_coverage_workspace__/crates/demo/src/lib.rs', 'DA:3,2', 'DA:7,0', 'end_of_record',
    'SF:/external/crates/demo/src/lib.rs', 'DA:1,1', 'end_of_record',
  ].join('\n');
  assert.deepEqual(parseRust(coverage, new Set(['crates/demo/src/lib.rs'])), {
    'crates/demo/src/lib.rs': { covered: 1, total: 2, uncovered: [7] },
  });
});

test('Node coverage requires a structured summary and consistent line counters', () => {
  const path = 'web/src/demo.ts';
  const covered = {
    path, coveredLineCount: 1, totalLineCount: 2,
    lines: [{ line: 1, count: 2 }, { line: 2, count: 0 }],
  };
  const tracked = new Set([path]);
  assert.deepEqual(parseWeb({ files: [covered] }, tracked, identity), {
    [path]: { covered: 1, total: 2, uncovered: [2] },
  });
  assert.throws(() => parseWeb({}, tracked, identity), /No Node coverage summary/);
  assert.throws(() => parseWeb({ files: [{ ...covered, lines: [] }] }, tracked, identity), /invalid/);
});

test('Repeated Node coverage records combine hits for the same mapped lines', () => {
  const path = 'web/src/demo.ts';
  const first = {
    path, coveredLineCount: 7, totalLineCount: 9,
    lines: [{ line: 6, count: 2 }, { line: 7, count: 0 }, { line: 8, count: 0 }],
  };
  const second = {
    ...first, lines: [{ line: 8, count: 0 }, { line: 6, count: 0 }, { line: 7, count: 1 }],
  };
  const tracked = new Set([path]);
  assert.deepEqual(parseWeb({ files: [first, second] }, tracked, identity), {
    [path]: { covered: 2, total: 3, uncovered: [8] },
  });
  const differentRange = { ...second, lines: [{ line: 9, count: 0 }, ...second.lines.slice(1)] };
  assert.throws(() => parseWeb({ files: [first, differentRange] }, tracked, identity), /Incompatible Node line ranges/);
});

test('Sparse TypeScript coverage counts only lines mapped back to source', () => {
  const path = 'web/src/config.ts';
  const entry = {
    path, coveredLineCount: 3, totalLineCount: 4,
    lines: [{ line: 2, count: 4 }, { line: 4, count: 0 }],
  };
  const tracked = new Set([path]);
  assert.deepEqual(parseWeb({ files: [entry] }, tracked, identity), {
    [path]: { covered: 1, total: 2, uncovered: [4] },
  });
  assert.throws(() => parseWeb({ files: [{ ...entry, coveredLineCount: 2 }] }, tracked, identity), /invalid/);
  const outOfRange = { ...entry, lines: [{ line: 5, count: 4 }, entry.lines[1]] };
  assert.throws(() => parseWeb({ files: [outOfRange] }, tracked, identity), /invalid/);
});

test('Baseline comparison lists changed, newly measured and no longer measured files', () => {
  const full = { covered: 2, total: 2, uncovered: [] };
  const partial = { covered: 1, total: 2, uncovered: [2] };
  const before = {
    version: 1,
    scope: { rust: 'Rust units', web: 'Web units' },
    rust: { files: { 'same.rs': full, 'gone.rs': full, 'old.rs': full } },
    web: { files: { 'same.ts': full } },
  };
  const after = {
    ...before,
    rust: { files: { 'same.rs': full, 'old.rs': partial, 'new.rs': full } },
  };
  assert.deepEqual(compareReports(before, after), {
    rust: {
      changed: { 'old.rs': { before: { covered: 2, total: 2 }, after: { covered: 1, total: 2 } } },
      added: ['new.rs'],
      removed: ['gone.rs'],
    },
    web: { changed: {}, added: [], removed: [] },
  });
  assert.throws(() => compareReports({ ...before, version: 2 }, after), /Unsupported baseline/);
});
