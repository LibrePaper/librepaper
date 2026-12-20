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
function countMarker(output, label) {
  const matches = [...(output ?? '').matchAll(new RegExp(`^${label}: (0|[1-9][0-9]{0,14})$`, 'gm'))];
  return matches.length === 1 ? Number(matches[0][1]) : null;
}

export function options(args) {
  if (args.length === 2 && args[0] === '--latest-restic') return { latestRestic: true, binary: resolve(args[1]) };
  if (args.length !== 3 || args[0] !== '--sanitized-bundle') {
    throw new Error('usage: historical.mjs --sanitized-bundle <directory> <librepaper-binary> | --latest-restic <librepaper-binary>');
  }
  return { bundle: resolve(args[1]), binary: resolve(args[2]) };
}

// Explicit operator mode: repository and read-only credentials come only from
// the operator environment. Never print subprocess output or private paths.
async function qualifyLatest(binary, verifier) {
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
    return qualify({ bundle: join(work, 'var/backups/librepaper/current'), binary, verifier });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function requireComplete(bundle) {
  const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'));
  if (manifest.missing && (!Array.isArray(manifest.missing) || manifest.missing.length)) throw new Error('backup contains missing objects');
}

function qualify({ bundle, binary, verifier }) {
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
    phase = 'historical replay';
    const replay = spawnSync(verifier, ['--ignored', '--exact', 'historical_copy_replays', '--nocapture'], { env, cwd: work, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const count = countMarker(replay.stdout, 'replayed historical documents');
    const failures = countMarker(replay.stdout, 'historical replay failures');
    const counts = [...(replay.stdout ?? '').matchAll(/^historical_replay ((?:[0-9]{1,12} ){6}[0-9]{1,12})$/gm)].at(-1);
    if (counts) {
      const [heads, labels, admission, projection, decode, history, query] = counts[1].split(' ');
      console.log(`heads=${heads} labels=${labels} errors admission=${admission} projection=${projection} decode=${decode} history=${history} query=${query}`);
    }
    const kinds = new Set([...(replay.stdout ?? '').matchAll(/^historical_error (unreadable|busy|storage|loro|fenced|trimmed)$/gm)].map(match => match[1]));
    if (kinds.size) console.log('Replay errors', [...kinds].join(', '));
    processDetail = describeResult(replay) + (failures === null ? '' : ` failures=${failures}`);
    if (replay.error || replay.status !== 0 || count === null || count < 1 || !counts || Number(counts[1].split(" ")[0]) !== count || failures !== 0) throw new Error('historical replay failed');
    return `historical backup restore and replay passed; replayed documents=${count}`;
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
    for (const path of [input.binary, verifier]) {
      if (!statSync(path).isFile()) throw new Error('invalid executable');
      accessSync(path, constants.X_OK);
    }
    console.log(input.latestRestic ? await qualifyLatest(input.binary, verifier) : qualify({ ...input, verifier }));
  } catch {
    console.error(`historical backup qualification failed; phase=${phase}${processDetail ? ` ${processDetail}` : ''}`);
    process.exitCode = 1;
  }
}
