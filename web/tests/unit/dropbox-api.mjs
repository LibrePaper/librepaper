import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { contentHash, configured } from '../../src/lib/dropbox/api.js';

test('Dropbox API remains unconfigured without an app key', () => {
  assert.equal(configured, false);
});

test('contentHash follows Dropbox block hash encoding', async () => {
  assert.equal(await contentHash(new Uint8Array()), '5df6e0e2761359d30a8275058e299fcc0381534545f55cf43e41983f5d4c9456');
});

test('OAuth callback is an external script and returns state and code to same origin', async () => {
  const html = await readFile(new URL('../../public/dropbox-callback.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../../public/dropbox-callback.js', import.meta.url), 'utf8');
  assert.match(html, /src="\/dropbox-callback\.js"/);
  assert.match(script, /state, code, error/);
  assert.match(script, /postMessage\([^;]*location\.origin\)/s);
});

test('Dropbox deletion includes the reviewed file revision as parent_rev', async () => {
  const api = await readFile(new URL('../../src/lib/dropbox/api.js', import.meta.url), 'utf8');
  assert.match(api, /files\/delete_v2[\s\S]*?\{ path, parent_rev: rev \}/);
  assert.match(api, /if \(!path \|\| !rev\)/);
});
