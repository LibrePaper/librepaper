import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectations, migrationComparison, migrationSummary, options, requireComplete, replaySummary } from './historical.mjs';

test('requires explicit sanitized staging acknowledgement and binary', () => {
  for (const args of [[], ['--latest'], ['--sanitized-bundle', 'bundle'], ['--database-url', 'postgres://remote', 'binary']]) {
    assert.throws(() => options(args), /usage:/);
  }
});
test('accepts only the local staged bundle interface', () => {
  const result = options(['--sanitized-bundle', '/tmp/bundle', '/tmp/librepaper']);
  assert.deepEqual(result, { bundle: '/tmp/bundle', binary: '/tmp/librepaper' });
  assert.throws(() => options(['--sanitized-bundle', '/tmp/bundle', '/tmp/librepaper', '--keep']));
});


test('latest restic requires an explicit mode and binary only', () => {
  assert.deepEqual(options(['--latest-restic', '/tmp/librepaper']), { latestRestic: true, binary: '/tmp/librepaper' });
  assert.throws(() => options(['--latest-restic']));
  assert.throws(() => options(['--latest-restic', '/tmp/librepaper', 'repository']));
});

test('rejects incomplete manifests before restore', () => {
  const directory = mkdtempSync(join(tmpdir(), 'historical-test-'));
  try {
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ missing: ['object'] }));
    assert.throws(() => requireComplete(directory), /missing objects/);
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ missing: [] }));
    assert.doesNotThrow(() => requireComplete(directory));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// Exercise the CLI in a private environment: these executables cannot contact
// a repository, and tar deliberately succeeds so dump alone must fail closed.
test('restic pins the newest matching snapshot and fails closed on dump failure', () => {
  const directory = mkdtempSync(join(tmpdir(), 'historical-pipeline-'));
  try {
    const bin = join(directory, 'bin');
    const temporary = join(directory, 'temporary');
    const calls = join(directory, 'calls.jsonl');
    mkdirSync(bin);
    mkdirSync(temporary);
    const newest = 'b'.repeat(64);
    const snapshots = [
      { id: 'a'.repeat(64), time: '2025-01-01T00:00:00Z', paths: ['/librepaper-backup.tar'] },
      { id: 'c'.repeat(64), time: '2026-01-01T00:00:00Z', paths: ['/unrelated'] },
      { id: newest, time: '2025-12-01T00:00:00Z', paths: ['/librepaper-backup.tar'] },
    ];
    const executable = (name, body) => writeFileSync(join(bin, name),
      `#!${process.execPath}\n${body}`, { mode: 0o700 });
    executable('restic', `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + '\\n');
      if (args.includes('snapshots')) {
        process.stdout.write(${JSON.stringify(JSON.stringify(snapshots))});
      } else {
        process.stdout.write('private-dump-content');
        process.stderr.write(process.env.RESTIC_PASSWORD);
        process.exitCode = 7;
      }
    `);
    executable('tar', `
      const fs = require('node:fs');
      const path = require('node:path');
      if (process.env.RESTIC_PASSWORD || process.env.RESTIC_REPOSITORY) process.exit(9);
      const work = process.argv[process.argv.indexOf('-C') + 1];
      const bundle = path.join(work, 'var/backups/librepaper/current');
      fs.mkdirSync(bundle, { recursive: true });
      fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ missing: [] }));
      process.stdin.resume();
      process.stdin.on('end', () => process.exit(0));
    `);
    const initdbMarker = join(directory, 'initdb-reached');
    executable('initdb', `require('node:fs').writeFileSync(${JSON.stringify(initdbMarker)}, 'reached'); process.exit(1);`);
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('./historical.mjs', import.meta.url)),
      '--latest-restic', process.execPath,
    ], {
      encoding: 'utf8',
      env: { PATH: bin, TMPDIR: temporary, CALLS: calls, LIBREPAPER_HISTORY_VERIFIER: process.execPath,
        RESTIC_PASSWORD: 'synthetic-secret-marker', RESTIC_REPOSITORY: 'synthetic-private-repository' },
    });
    assert.equal(result.status, 1);
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse), [
      ['--no-lock', '--no-cache', 'snapshots', '--json', '--path', '/librepaper-backup.tar'],
      ['--no-lock', '--no-cache', 'dump', newest, '/librepaper-backup.tar'],
    ]);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'historical backup qualification failed; phase=archive extraction\n');
    for (const sensitive of ['synthetic-secret-marker', 'synthetic-private-repository', 'private-dump-content', directory, newest]) {
      assert.ok(!(result.stdout + result.stderr).includes(sensitive));
    }
    assert.ok(!readdirSync(directory).includes('initdb-reached'));
    assert.deepEqual(readdirSync(temporary), []);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


test('expected counts reject malformed values and permit zero labels', () => {
  const fingerprint = 'a'.repeat(64);
  assert.deepEqual(expectations({
    LIBREPAPER_EXPECTED_HEADS: '3',
    LIBREPAPER_EXPECTED_LABELS: '0',
    LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT: fingerprint,
  }, '/tmp/baseline'), { heads: 3, labels: 0, fingerprint });
  for (const value of ['', '-1', '1.5', '1e3', ' 1', '1000000000000']) {
    assert.throws(() => expectations({ LIBREPAPER_EXPECTED_HEADS: value }), /invalid expected count/);
    assert.throws(() => expectations({ LIBREPAPER_EXPECTED_LABELS: value }), /invalid expected count/);
  }
  assert.throws(() => expectations({ LIBREPAPER_EXPECTED_HEADS: '0' }), /invalid expected count/);
  assert.throws(() => expectations({ LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT: fingerprint }), /invalid expected migration fingerprint/);
  assert.throws(() => expectations({ LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT: 'A'.repeat(64) }, '/tmp/baseline'), /invalid expected migration fingerprint/);
});

test('replay enforces either supplied count and allows zero labels by default', () => {
  const noHistory = 'historical_replay 3 0 0 0 0 0 0';
  assert.equal(replaySummary(noHistory).passed, true);
  assert.equal(replaySummary(noHistory, { heads: 3, labels: 0 }).passed, true);
  assert.equal(replaySummary(noHistory, { heads: 4 }).passed, false);
  assert.equal(replaySummary(noHistory, { labels: 1 }).passed, false);
});

test('replay requires exactly one complete aggregate', () => {
  const valid = 'historical_replay 3 2 0 0 0 0 0';
  assert.equal(replaySummary(valid).passed, true);
  assert.equal(replaySummary('harness output\n' + valid + '\n').heads, 3);
  for (const output of ['', valid + '\n' + valid, valid + ' extra', 'historical_replay 1 0 0', 'historical_replay -1 0 0 0 0 0 0', 'historical_replay 1000000000000 0 0 0 0 0 0']) {
    assert.equal(replaySummary(output), null);
  }
  assert.equal(replaySummary('historical_replay 0 0 0 0 0 0 0').passed, false);
  for (let index = 2; index < 7; index++) {
    const counts = [1, 0, 0, 0, 0, 0, 0];
    counts[index] = 1;
    assert.equal(replaySummary('historical_replay ' + counts.join(' ')).passed, false);
  }
  assert.equal(replaySummary(valid + '\nhistorical_error storage').passed, false);
  assert.equal(replaySummary(valid + '\nhistorical_error private-unrecognized').passed, false);
  assert.deepEqual(replaySummary(valid + '\nhistorical_error private-unrecognized').kinds, []);
});

test('migration rehearsal parses a single strict result and compares fingerprints privately', () => {
  const fingerprint = 'a'.repeat(64);
  const valid = `migration_result 3 2 1 1 4 0 ${fingerprint}`;
  const parsed = migrationSummary(valid);
  assert.equal(parsed.passed, true);
  assert.equal(migrationSummary(`harness output\n${valid}\n`).fingerprint, fingerprint);
  for (const output of ['', valid + '\n' + valid, valid + ' extra', valid.replace('migration_result', 'migration_resultx'),
    `migration_result 0 2 1 1 4 0 ${fingerprint}`,
    `migration_result 3 2 1 1 4 0 ${'A'.repeat(64)}`, `migration_result 1000000000000 2 1 1 4 0 ${fingerprint}`]) {
    assert.equal(migrationSummary(output), null);
  }
  assert.equal(migrationSummary(`migration_result 3 2 2 1 4 0 ${fingerprint}`).passed, false);
  assert.equal(migrationSummary(`migration_result 3 2 0 0 0 3 ${fingerprint}`).passed, false);
  assert.equal(migrationComparison(parsed, migrationSummary(valid)).passed, true);
  assert.equal(migrationComparison(parsed, parsed, fingerprint).passed, true);
  assert.equal(migrationComparison(parsed, parsed, 'b'.repeat(64)).passed, false);
  assert.equal(migrationComparison(parsed, migrationSummary(valid.replace(fingerprint, 'b'.repeat(64)))).passed, false);
  const fixed = migrationSummary(`migration_result 3 3 0 0 4 0 ${fingerprint}`);
  assert.equal(migrationComparison(parsed, fixed).passed, true);
  assert.equal(migrationComparison(fixed, parsed).passed, false);
  assert.equal(migrationComparison(null, parsed).equal, false);
});

test('CLI rejects invalid migration or count expectations before snapshot selection', () => {
  const directory = mkdtempSync(join(tmpdir(), 'historical-migration-args-'));
  try {
    const binary = join(directory, 'librepaper');
    const verifier = join(directory, 'verifier');
    const identicalBaseline = join(directory, 'baseline-copy');
    writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const verifierBytes = '#!/bin/sh\nexit 0\n';
    writeFileSync(verifier, verifierBytes, { mode: 0o700 });
    writeFileSync(identicalBaseline, verifierBytes, { mode: 0o700 });
    const script = fileURLToPath(new URL('./historical.mjs', import.meta.url));
    const run = (env, args = ['--sanitized-bundle', join(directory, 'missing-fixture'), binary]) => spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8', env: { PATH: process.env.PATH, LIBREPAPER_HISTORY_VERIFIER: verifier, ...env },
    });
    for (const result of [
      run({ LIBREPAPER_MIGRATION_SEED: '17' }),
      run({ LIBREPAPER_EXPECTED_HEADS: '0', PATH: directory }, ['--latest-restic', binary]),
      run({ LIBREPAPER_MIGRATION_BASELINE: identicalBaseline, LIBREPAPER_MIGRATION_SEED: '17' }),
    ]) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /phase=arguments/);
      assert.equal(result.stdout, '');
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('synthetic migration requires different application and verifier bytes before starting a cluster', t => {
  const work = mkdtempSync(join(tmpdir(), 'migration-inputs-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./migration-rehearsal.sh', import.meta.url));
  for (const [kind, contents] of [['applications', ['a', 'b', 'a', 'd']], ['verifiers', ['a', 'b', 'c', 'b']]]) {
    const paths = contents.map((content, i) => {
      const path = join(work, kind + i);
      writeFileSync(path, content, { mode: 0o700 });
      return path;
    });
    const result = spawnSync('bash', [script, ...paths], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, new RegExp('expected distinct previous and current ' + kind));
  }
});
