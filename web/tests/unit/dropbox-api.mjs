import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { beginDesktopConnect, configured, connect, contentHash, createDropboxClient } from '../../src/lib/dropbox/api.js';
import { setHostSwitches } from '../../src/lib/host-switches.js';

const configure = () => setHostSwitches({ dropbox: { app_key: 'test-app-key' } });

test('Dropbox is configured by the server answer, not by the build', async () => {
  setHostSwitches({});
  assert.equal(configured(), false);
  await assert.rejects(beginDesktopConnect(), /not configured/);
  configure();
  assert.equal(configured(), true);
  const pending = await beginDesktopConnect();
  assert.equal(new URL(pending.url).searchParams.get('client_id'), 'test-app-key');
});

test('desktop Dropbox authorization uses PKCE and exchanges one trimmed code without a redirect URI', async (context) => {
  configure();
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/oauth2/token')) return Response.json({ access_token: 'access', expires_in: 3600 });
    return Response.json({ account_id: 'account', email: 'reader@example.test' });
  };
  const pending = await beginDesktopConnect();
  const authorize = new URL(pending.url);
  assert.equal(authorize.origin, 'https://www.dropbox.com');
  assert.equal(authorize.searchParams.get('response_type'), 'code');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('code_challenge'));
  assert.equal(authorize.searchParams.has('redirect_uri'), false);
  assert.equal(authorize.searchParams.has('state'), false);
  const client = await pending.finish('  auth-code  ');
  assert.equal(client.accountId, 'account');
  const tokenBody = new URLSearchParams(calls[0].options.body);
  assert.equal(tokenBody.get('code'), 'auth-code');
  assert.ok(tokenBody.get('code_verifier'));
  assert.equal(tokenBody.has('redirect_uri'), false);
  const verifier = tokenBody.get('code_verifier');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  assert.equal(authorize.searchParams.get('code_challenge'), challenge);
  assert.equal(calls[1].url.endsWith('/users/get_current_account'), true);
  await assert.rejects(pending.finish('again'), /already been finished/);
});

test('desktop Dropbox authorization validates empty codes and cannot be reused', async () => {
  configure();
  const pending = await beginDesktopConnect();
  await assert.rejects(pending.finish('  '), /code is required/);
  await assert.rejects(pending.finish('valid'), /already been finished/);
});

test('desktop Dropbox authorization expires after five minutes', async (context) => {
  configure();
  const originalNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  context.after(() => { Date.now = originalNow; });
  const pending = await beginDesktopConnect();
  now += 5 * 60 * 1000;
  await assert.rejects(pending.finish('valid-code'), /timed out/);
});

test('contentHash follows Dropbox block hash encoding', async () => {
  const reference = (bytes) => {
    const blocks = [];
    for (let i = 0; i < bytes.length; i += 4 * 1024 * 1024) {
      blocks.push(createHash('sha256').update(bytes.subarray(i, i + 4 * 1024 * 1024)).digest());
    }
    return createHash('sha256').update(Buffer.concat(blocks)).digest('hex');
  };
  const empty = new Uint8Array();
  const multiBlock = Uint8Array.from({ length: 4 * 1024 * 1024 + 19 }, (_, i) => i % 251);
  assert.equal(await contentHash(empty), reference(empty));
  assert.equal(await contentHash(multiBlock), reference(multiBlock));
});

test('OAuth callback returns state and code on a state-keyed same-origin channel', async () => {
  const html = await readFile(new URL('../../public/dropbox-callback.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../../public/dropbox-callback.js', import.meta.url), 'utf8');
  assert.match(html, /src="\/dropbox-callback\.js"/);
  assert.match(script, /state, code, error/);
  assert.match(script, /new BroadcastChannel\(`librepaper-dropbox:\$\{state\}`\)/);
  assert.match(script, /channel\.postMessage\(\{ type: 'librepaper-dropbox-oauth', state, code, error \}\)/);
  const api = await readFile(new URL('../../src/lib/dropbox/api.js', import.meta.url), 'utf8');
  assert.match(api, /new BroadcastChannel\(`librepaper-dropbox:\$\{state\}`\)/);
  assert.doesNotMatch(api, /popup\.closed|window\.opener/);
});

test('Dropbox client lists recursive relative paths and uses revisions for writes', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/files/list_folder')) return Response.json({ entries: [
      { '.tag': 'file', path_display: '/Root/Sub/Doc.tex', rev: 'r1', content_hash: 'h1' },
    ], has_more: false });
    if (String(url).endsWith('/files/upload')) return Response.json({ rev: 'r2', content_hash: 'h2' });
    if (String(url).endsWith('/files/delete_v2')) return Response.json({ metadata: { '.tag': 'file' } });
    return new Response(null, { status: 200 });
  };
  const client = createDropboxClient('test-token', 'account', Date.now() + 60_000);
  assert.deepEqual(await client.listFiles('/Root'), [{ path: 'Sub/Doc.tex', rev: 'r1', hash: 'h1' }]);
  const listArgs = JSON.parse(calls[0].options.body);
  assert.equal(listArgs.recursive, true);
  assert.deepEqual(await client.upload('/Root/Sub/Doc.tex', new Uint8Array([1]), 'r1'), { rev: 'r2', hash: 'h2' });
  const uploadArgs = JSON.parse(calls[1].options.headers['Dropbox-API-Arg']);
  assert.deepEqual(uploadArgs.mode, { '.tag': 'update', update: 'r1' });
  await client.remove('/Root/Sub/Doc.tex', 'r2');
  assert.deepEqual(JSON.parse(calls[2].options.body), { path: '/Root/Sub/Doc.tex', parent_rev: 'r2' });
});

test('Dropbox client rejects stale download revisions and file IDs, and missing delete revisions', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => new Response('bytes', { status: 200, headers: { 'Dropbox-API-Result': JSON.stringify({ rev: 'newer', id: 'id:new' }) } });
  const client = createDropboxClient('test-token', 'account', Date.now() + 60_000);
  await assert.rejects(client.download('/doc.tex', 'older'), /revision changed/);
  await assert.rejects(client.download('/doc.tex', 'newer', 'id:original'), { status: 409, stale: true });
  await assert.rejects(client.remove('/doc.tex', null), /revision are required/);
});

test('folder listing exposes only safe structured Dropbox error fields', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => Response.json({ error: { '.tag': 'missing_scope', required_scope: 'files.metadata.read', token: 'secret' }, error_summary: 'also/bad' }, { status: 403 });
  const client = createDropboxClient('secret-token', 'account', Date.now() + 60_000);
  await assert.rejects(client.listFolders(''), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.tag, 'missing_scope');
    assert.equal(error.requiredScope, 'files.metadata.read');
    assert.equal(JSON.stringify(error).includes('secret'), false);
    assert.equal(error.token, undefined);
    return true;
  });
});

test('folder listing checks a provided token scope before requesting', async () => {
  const client = createDropboxClient('secret-token', 'account', Date.now() + 60_000, 'files.content.read');
  await assert.rejects(client.listFolders(''), (error) => error.tag === 'missing_scope' && error.requiredScope === 'files.metadata.read');
  await assert.rejects(client.listFiles(''), (error) => error.tag === 'missing_scope' && error.requiredScope === 'files.metadata.read');
});

test('expired and missing Dropbox paths keep safe status tags', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  const expired = createDropboxClient('secret-token', 'account', Date.now() - 1);
  await assert.rejects(expired.listFiles(''), (error) => error.status === 401 && error.tag === 'expired');

  globalThis.fetch = async () => Response.json({ error: { path: { '.tag': 'not_found' } } }, { status: 409 });
  const client = createDropboxClient('secret-token', 'account', Date.now() + 60_000);
  await assert.rejects(client.listFiles('/gone'), (error) => error.status === 409 && error.tag === 'not_found');
  assert.equal(client.displayName, null);
});

test('Dropbox preserves missing-scope 401 and tags stale upload conflicts', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  const client = createDropboxClient('secret-token', 'account', Date.now() + 60_000);
  globalThis.fetch = async () => Response.json({ error: { '.tag': 'missing_scope', required_scope: 'files.content.write' } }, { status: 401 });
  await assert.rejects(client.upload('/doc.tex', new Uint8Array([1]), null), (error) => {
    assert.equal(error.status, 401);
    assert.equal(error.tag, 'missing_scope');
    assert.equal(error.requiredScope, 'files.content.write');
    return true;
  });

  globalThis.fetch = async () => Response.json({ error: { path: { '.tag': 'conflict' } } }, { status: 409 });
  await assert.rejects(client.upload('/doc.tex', new Uint8Array([1]), 'r1'), (error) => error.status === 409 && error.tag === 'stale' && error.stale === true);
});

test('Dropbox accepts a same-revision upload only when the returned hash matches the submitted bytes', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  const client = createDropboxClient('secret-token', 'account', Date.now() + 60_000);
  const bytes = new Uint8Array([1, 2, 3]);
  const hash = await contentHash(bytes);
  globalThis.fetch = async () => Response.json({ rev: 'r1', content_hash: hash });

  assert.deepEqual(await client.upload('/doc.tex', bytes, 'r1'), { rev: 'r1', hash });
  await assert.rejects(client.upload('/doc.tex', new Uint8Array([4]), 'r1'), /Dropbox upload did not create a new revision/);
});

test('cancelling a popup sign-in ends the wait and closes its channel', async (context) => {
  configure();
  const originals = [globalThis.window, globalThis.location, globalThis.BroadcastChannel];
  context.after(() => { [globalThis.window, globalThis.location, globalThis.BroadcastChannel] = originals; });
  let closed = 0;
  globalThis.location = { origin: 'https://paper.example' };
  globalThis.window = { open: () => ({ location: { assign() {} }, close() {} }) };
  globalThis.BroadcastChannel = class { close() { closed++; } };
  const controller = new AbortController();
  const attempt = connect({ signal: controller.signal });
  controller.abort();
  await assert.rejects(attempt, { name: 'AbortError' });
  assert.equal(closed, 1);
});

test('a folder is found by id, and anything but a folder is not found', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  let answer = { '.tag': 'folder', id: 'id:one', path_display: '/Renamed' };
  let sent;
  globalThis.fetch = async (url, options) => { sent = { url: String(url), body: JSON.parse(options.body) }; return Response.json(answer); };
  const client = createDropboxClient('token', 'account', Date.now() + 60_000);
  assert.deepEqual(await client.folder('id:one'), { id: 'id:one', path: '/Renamed' });
  assert.ok(sent.url.endsWith('/files/get_metadata'));
  assert.deepEqual(sent.body, { path: 'id:one' });
  answer = { '.tag': 'file', id: 'id:one', path_display: '/Renamed' };
  await assert.rejects(client.folder('id:one'), { tag: 'not_found' });
});

test('reads carry a deadline and the caller\'s signal; writes only the signal', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  const signals = [];
  globalThis.fetch = async (url, options) => {
    signals.push(options.signal);
    if (String(url).endsWith('/files/download')) return new Response('x', { headers: { 'Dropbox-API-Result': '{"rev":"r"}' } });
    if (String(url).endsWith('/files/upload')) return Response.json({ rev: 'r2', content_hash: 'h' });
    return Response.json({ entries: [], has_more: false });
  };
  const client = createDropboxClient('token', 'account', Date.now() + 60_000);
  await client.listFiles('/a');
  await client.download('/a/f', 'r');
  await client.upload('/a/f', new Uint8Array(), 'r');
  await client.remove('/a/f', 'r');
  assert.ok(signals[0] instanceof AbortSignal);
  assert.ok(signals[1] instanceof AbortSignal);
  assert.deepEqual(signals.slice(2), [undefined, undefined]);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  signals.length = 0;
  await client.listFolders('/a', options);
  await client.download('/a/f', 'r', null, options);
  await client.upload('/a/f', new Uint8Array(), 'r', options);
  await client.remove('/a/f', 'r', options);
  controller.abort();
  assert.ok(signals.every((signal) => signal.aborted));
});
