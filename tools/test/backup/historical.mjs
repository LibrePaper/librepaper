#!/usr/bin/env node
// Restore a trusted CLI bundle into a disposable, socket-only PostgreSQL cluster.
import { accessSync, constants, appendFileSync, realpathSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Only these locally assigned labels and numeric process results reach the CLI.
let phase = 'arguments';
let processDetail = '';
function describeResult(result) {
  const code = Number.isInteger(result.status) ? `exit=${result.status}` : 'exit=unavailable';
  const signal = /^(SIGINT|SIGTERM|SIGKILL|SIGABRT|SIGSEGV|SIGPIPE|SIGHUP|SIGQUIT|SIGBUS|SIGILL|SIGFPE)$/.test(result.signal ?? '') ? ` signal=${result.signal}` : '';
  return `${code}${signal}`;
}
export function replaySummary(output, { heads: expectedHeads, labels: expectedLabels } = {}) {
  const lines = (output ?? '').split('\n');
  const aggregates = lines.filter(line => line.startsWith('historical_replay'));
  const match = aggregates.length === 1 && /^historical_replay ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12})$/.exec(aggregates[0]);
  if (!match) return null;
  const [heads, labels, admission, projection, decode, history, query] = match.slice(1).map(Number);
  const kinds = [...new Set(lines.filter(line => /^historical_error (unreadable|busy|storage|loro|fenced|trimmed)$/.test(line)).map(line => line.slice(17)))];
  const passed = heads > 0 && (expectedHeads === undefined || heads === expectedHeads)
    && (expectedLabels === undefined || labels === expectedLabels)
    && admission + projection + decode + history + query === 0 && !lines.some(line => line.startsWith('historical_error'));
  return { heads, labels, admission, projection, decode, history, query, kinds, passed };
}

export function migrationSummary(output) {
  const lines = (output ?? '').split('\n');
  const aggregates = lines.filter(line => line.startsWith('migration_result'));
  const match = aggregates.length === 1 && /^migration_result ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9]{1,12}) ([0-9a-f]{64})$/.exec(aggregates[0]);
  if (!match) return null;
  const [heads, labels, failed, recovered, edits, noText] = match.slice(1, 7).map(Number);
  if (!heads || noText > heads) return null;
  return { heads, labels, failed, recovered, edits, noText, fingerprint: match[7],
    passed: edits > 0 && noText < heads && failed === recovered };
}

export function migrationComparison(baseline, candidate, expectedFingerprint) {
  if (!baseline || !candidate) return { equal: false };
  const equal = (expectedFingerprint === undefined || baseline.fingerprint === expectedFingerprint)
    && baseline.labels + baseline.failed === candidate.labels + candidate.failed
    && ['heads', 'edits', 'noText', 'fingerprint']
    .every(key => baseline[key] === candidate[key]);
  return { equal, counts: candidate, passed: baseline.passed && candidate.passed && candidate.failed <= baseline.failed && equal };
}

export function options(args) {
  if (args.length === 2 && args[0] === '--latest-restic') return { latestRestic: true, binary: resolve(args[1]) };
  if (args.length !== 3 || args[0] !== '--sanitized-bundle') {
    throw new Error('usage: historical.mjs --sanitized-bundle <directory> <librepaper-binary> | --latest-restic <librepaper-binary>');
  }
  return { bundle: resolve(args[1]), binary: resolve(args[2]) };
}

export function expectations(env, migrationBaseline) {
  function count(name, minimum) {
    const value = env[name];
    if (value === undefined) return undefined;
    if (!/^[0-9]{1,12}$/.test(value) || Number(value) < minimum) throw new Error('invalid expected count');
    return Number(value);
  }

  const fingerprint = env.LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT;
  if (fingerprint !== undefined && (!migrationBaseline || !/^[0-9a-f]{64}$/.test(fingerprint))) {
    throw new Error('invalid expected migration fingerprint');
  }
  return { heads: count('LIBREPAPER_EXPECTED_HEADS', 1), labels: count('LIBREPAPER_EXPECTED_LABELS', 0), fingerprint };
}

// Explicit operator mode: repository and read-only credentials come only from
// the operator environment. Never print subprocess output or private paths.
async function qualifyLatest({ binary, ...input }) {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'librepaper-restic-'));
  try {
    phase = 'snapshot selection';
    const snapshots = spawnSync('restic', ['--no-lock', '--no-cache', 'snapshots', '--json', '--path', '/librepaper-backup.tar'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    processDetail = describeResult(snapshots);
    if (snapshots.error || snapshots.status !== 0) throw new Error('snapshot selection failed');
    processDetail = '';
    const candidates = JSON.parse(snapshots.stdout);
    if (!Array.isArray(candidates)) throw new Error('invalid snapshot list');
    const newest = candidates.filter(s => Array.isArray(s.paths) && s.paths.includes('/librepaper-backup.tar'))
      .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
    if (!newest || !/^[a-f0-9]{64}$/.test(newest.id) || !Number.isFinite(Date.parse(newest.time))) throw new Error('no valid snapshot');
    phase = 'archive extraction';
    const dump = spawn('restic', ['--no-lock', '--no-cache', 'dump', newest.id, '/librepaper-backup.tar'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let tar;
    try {
      tar = spawn('tar', ['-x', '-f', '-', '-C', work, '--no-same-owner', '--no-same-permissions', '--', 'var/backups/librepaper/current'], { env: { PATH: process.env.PATH, LC_ALL: 'C' }, stdio: ['pipe', 'ignore', 'ignore'] });
      const finished = child => new Promise(resolve => {
        child.once('error', () => resolve(false));
        child.once('close', code => resolve(code === 0));
      });
      const dumped = finished(dump);
      const extracted = finished(tar);
      tar.stdin.on('error', () => { dump.kill(); });
      dump.stdout.pipe(tar.stdin);
      const statuses = await Promise.all([dumped, extracted]);
      if (!statuses.every(Boolean)) throw new Error('backup extraction failed');
    } finally {
      dump.kill();
      tar?.kill();
    }
    return qualify({ bundle: join(work, 'var/backups/librepaper/current'), binary, ...input });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function requireComplete(bundle) {
  const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'));
  if (manifest.missing && (!Array.isArray(manifest.missing) || manifest.missing.length)) throw new Error('backup contains missing objects');
}

function qualify({ bundle, binary, verifier, migrationBaseline, migrationSeed, expected }) {
  phase = 'bundle validation';
  processDetail = '';
  requireComplete(bundle);
  if (!statSync(bundle).isDirectory() || !statSync(binary).isFile()) throw new Error('invalid input');
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'librepaper-historical-'));
  const socket = join(work, 'socket');
  const cluster = join(work, 'postgres');
  mkdirSync(socket, { mode: 0o700 });
  // Do not inherit deployment URLs, service settings, credentials or PG options.
  const env = { PATH: process.env.PATH, HOME: work, LC_ALL: 'C', PGHOST: socket, PGPORT: '5432', PGUSER: 'qualifier', TMPDIR: realpathSync(tmpdir()), LIBREPAPER_HISTORICAL_SOCKET: socket };
  let started = false;
  let migrationFailure;
  function run(command, args, label) {
    phase = label;
    processDetail = '';
    const result = spawnSync(command, args, { env, cwd: work, stdio: 'ignore' });
    processDetail = describeResult(result);
    if (result.error || result.status !== 0) throw new Error('historical qualification step failed');
  }
  try {
    run('initdb', ['-D', cluster, '-U', 'qualifier', '--auth-local=trust', '--auth-host=reject', '--encoding=UTF8'], 'cluster initialization');
    // Put paths in PostgreSQL configuration, never pg_ctl's shell options.
    const quotedSocket = socket.replaceAll('\\', '\\\\').replaceAll("'", "''");
    appendFileSync(join(cluster, 'postgresql.conf'), `\nlisten_addresses = ''\nunix_socket_directories = '${quotedSocket}'\n`);
    run('pg_ctl', ['-D', cluster, '-l', join(work, 'postgres.log'), '-w', 'start'], 'cluster startup');
    started = true;
    run('createdb', ['historical'], 'database creation');
    const config = join(work, 'restore.toml');
    writeFileSync(config, `[storage]\ndirectory = "restored-data"\ndatabase_url = "postgresql:///historical?host=${encodeURIComponent(socket)}&user=qualifier"\nfsync = false\n`, { mode: 0o600 });
    // The existing restore CLI verifies the manifest and objects and enforces
    // an empty database and absent destination. Never start the application:
    // historical sessions and outbound integrations are not activated.
    run(binary, ['admin', 'restore', '--config', config, bundle, join(work, 'restored-data')], 'bundle restore');
    if (migrationBaseline) {
      phase = 'migration rehearsal';
      const migrationEnv = migrationSeed === undefined ? env : { ...env, LIBREPAPER_MIGRATION_SEED: migrationSeed };
      const rehearse = executable => spawnSync(executable, ['--ignored', '--exact', 'migration_rehearsal', '--nocapture'],
        { env: migrationEnv, cwd: work, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      const baseline = rehearse(migrationBaseline);
      const candidate = rehearse(verifier);
      const baselineSummary = migrationSummary(baseline.stdout);
      const candidateSummary = migrationSummary(candidate.stdout);
      for (const [engine, result] of [['baseline', baseline], ['candidate', candidate]]) {
        for (const [, category, count] of (result.stdout ?? '').matchAll(/^migration_(legacy_main|legacy_extensions|legacy_both|mismatches) ([0-9]{1,12})$/gm)) {
          console.log(`${engine} ${category}=${count}`);
        }
      }
      const comparison = migrationComparison(baselineSummary, candidateSummary, expected.fingerprint);
      if (comparison.counts) {
        const { heads, labels, failed, recovered, edits, noText } = comparison.counts;
        console.log(`migration counts baseline_failed=${baselineSummary.failed} heads=${heads} labels=${labels} failed=${failed} recovered=${recovered} edits=${edits} no_text=${noText} equal=${comparison.equal}`);
      } else console.log(`migration counts available=false equal=${comparison.equal}`);
      if (baseline.error || baseline.status !== 0 || candidate.error || candidate.status !== 0 || !comparison.passed) {
        migrationFailure = `baseline ${describeResult(baseline)} candidate ${describeResult(candidate)}`;
        console.error(`migration rehearsal failed ${migrationFailure}`);
      }
    }
    phase = 'historical replay';
    const replay = spawnSync(verifier, ['--ignored', '--exact', 'historical_copy_replays', '--nocapture'], { env, cwd: work, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const summary = replaySummary(replay.stdout, expected);
    if (summary) {
      const { heads, labels, admission, projection, decode, history, query, kinds } = summary;
      console.log(`heads=${heads} labels=${labels} errors admission=${admission} projection=${projection} decode=${decode} history=${history} query=${query}`);
      if (kinds.length) console.log(`replay errors=${kinds.join(',')}`);
    }
    processDetail = describeResult(replay);
    if (replay.error || replay.status !== 0 || !summary?.passed) throw new Error('historical replay failed');
    if (migrationFailure) {
      phase = 'migration rehearsal';
      processDetail = migrationFailure;
      throw new Error('migration rehearsal failed');
    }
    return 'historical backup restore and replay passed';
  } finally {
    if (started) {
      const stopped = spawnSync('pg_ctl', ['-D', cluster, '-m', 'immediate', '-w', 'stop'], { env, stdio: 'ignore' });
      if (stopped.error || stopped.status !== 0) {
        // Do not delete files beneath a potentially running database.
        phase = 'cluster cleanup';
        processDetail = describeResult(stopped);
        throw new Error('private PostgreSQL cleanup failed; local temporary directory retained');
      }
    }
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const input = options(process.argv.slice(2));
    const verifier = resolve(process.env.LIBREPAPER_HISTORY_VERIFIER);
    const migrationBaseline = process.env.LIBREPAPER_MIGRATION_BASELINE ? resolve(process.env.LIBREPAPER_MIGRATION_BASELINE) : undefined;
    const migrationSeed = process.env.LIBREPAPER_MIGRATION_SEED;
    if (migrationSeed !== undefined && !migrationBaseline) throw new Error('seed requires a baseline');
    if (migrationSeed !== undefined && !/^[0-9]{1,12}$/.test(migrationSeed)) throw new Error('invalid migration seed');
    const expected = expectations(process.env, migrationBaseline);
    for (const path of [input.binary, verifier, ...(migrationBaseline ? [migrationBaseline] : [])]) {
      if (!statSync(path).isFile()) throw new Error('invalid executable');
      accessSync(path, constants.X_OK);
    }
    if (migrationBaseline && readFileSync(migrationBaseline).equals(readFileSync(verifier))) throw new Error('distinct verifiers required');
    const qualification = { ...input, verifier, migrationBaseline, migrationSeed, expected };
    console.log(input.latestRestic ? await qualifyLatest(qualification) : qualify(qualification));
  } catch {
    console.error(`historical backup qualification failed; phase=${phase}${processDetail ? ` ${processDetail}` : ''}`);
    process.exitCode = 1;
  }
}
