#!/usr/bin/env node
// Offline qualification of an operator-staged, sanitized CLI backup bundle.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function options(args) {
  if (args.length !== 3 || args[0] !== '--sanitized-bundle') {
    throw new Error('usage: historical.mjs --sanitized-bundle <directory> <librepaper-binary>');
  }
  return { bundle: resolve(args[1]), binary: resolve(args[2]) };
}

export function qualify({ bundle, binary }) {
  if (!statSync(bundle).isDirectory() || !statSync(binary).isFile()) throw new Error('invalid input');
  const work = mkdtempSync(join(tmpdir(), 'librepaper-historical-'));
  const socket = join(work, 'socket');
  const cluster = join(work, 'postgres');
  mkdirSync(socket, { mode: 0o700 });
  // Do not inherit deployment URLs, service settings, credentials or PG options.
  const env = { PATH: process.env.PATH, HOME: work, LC_ALL: 'C', PGHOST: socket, PGPORT: '5432', PGUSER: 'qualifier' };
  let started = false;
  function run(command, args) {
    const result = spawnSync(command, args, { env, cwd: work, stdio: 'ignore' });
    if (result.error || result.status !== 0) throw new Error('historical qualification step failed');
  }
  try {
    run('initdb', ['-D', cluster, '-U', 'qualifier', '--auth-local=trust', '--auth-host=reject']);
    run('pg_ctl', ['-D', cluster, '-l', join(work, 'postgres.log'), '-o', `-c listen_addresses='' -c unix_socket_directories='${socket}'`, '-w', 'start']);
    started = true;
    run('createdb', ['historical']);
    const config = join(work, 'restore.toml');
    writeFileSync(config, `[storage]\ndirectory = "restored-data"\ndatabase_url = "postgresql:///historical?host=${encodeURIComponent(socket)}&user=qualifier"\nfsync = false\n`, { mode: 0o600 });
    // The existing restore CLI verifies the manifest and objects and enforces
    // an empty database and absent destination. Never start the application:
    // historical sessions and outbound integrations are not activated.
    run(binary, ['admin', 'restore', '--config', config, bundle, join(work, 'restored-data')]);
    return 'historical backup restore passed';
  } finally {
    if (started) {
      const stopped = spawnSync('pg_ctl', ['-D', cluster, '-m', 'immediate', '-w', 'stop'], { env, stdio: 'ignore' });
      if (stopped.error || stopped.status !== 0) {
        // Do not delete files beneath a potentially running database.
        throw new Error('private PostgreSQL cleanup failed; local temporary directory retained');
      }
    }
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(qualify(options(process.argv.slice(2)))); }
  catch { console.error('historical backup qualification failed; no private details printed'); process.exitCode = 1; }
}
