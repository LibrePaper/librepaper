import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PINNED_FILES } from '../assets/pins-lock.mjs';
import { ARCHIVED_FILES, MEASURED_MODULES } from './source-archive.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(repo, 'tools/release/source-archive.mjs');
const usage = 'usage: node tools/release/source-archive.mjs VERSION OUTPUT_DIR';

// The archive must carry every file the web build reads, or a distribution build fails offline.
test('every module the web build reads is accounted for in the archive', () => {
  const source = readFileSync(path.join(repo, 'web/tools/compiler-visual/vite.mjs'), 'utf8');
  const modules = [...source.matchAll(/moduleDigest\("([^"]+)"\)/g)].map((match) => match[1]);
  assert.ok(modules.length > 0, 'vite.mjs names the modules it digests');
  for (const name of modules) {
    assert.ok(MEASURED_MODULES.includes(name), `${name} is read by the web build and must be in MEASURED_MODULES`);
  }
  for (const [name, { prefix }] of PINNED_FILES) {
    if (prefix === 'glue' || prefix === 'vendor') {
      assert.ok(ARCHIVED_FILES.includes(name), `${name} is read from web/${prefix} and must be in ARCHIVED_FILES`);
    }
  }
  // Compiled modules are measured, not archived, so no .wasm file may be archived.
  for (const name of ARCHIVED_FILES) {
    assert.ok(!name.endsWith('.wasm'), `${name} is compiled code and must not be in ARCHIVED_FILES`);
  }
});

// Argument errors must stop before anything is downloaded or written.
test('wrong arguments exit 2 and print the usage', () => {
  for (const args of [[], ['v0.0.108', path.join(os.tmpdir(), 'unused-source-archive')]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2, `arguments ${JSON.stringify(args)} must exit 2`);
    assert.ok(result.stderr.includes(usage), `arguments ${JSON.stringify(args)} must print the usage`);
  }
});
