import assert from 'node:assert/strict';
import { test } from 'node:test';
import { _testing } from '../../src/lib/desktop/client.js';
import { applyBranch, branchStatus, checkBranch, connectBranch, disconnectBranch, listBranches, readBranchFile, retryBranch } from '../../src/lib/desktop/branches.js';
import { applyFolder, checkFolder, chooseFolder, disconnectFolder, folderStatus, readFolderFile, readFolderIgnore, retryFolder, saveFolderIgnore } from '../../src/lib/desktop/folders.js';

const project = 'https://example.test/docs/project';

function shell(current = '3.7.0') {
  globalThis.window = { __LIBREPAPER_DESKTOP__: { base: 'http://desktop/', version: current, protocol: { oldest: 3, current } } };
}

test('folder adapter sends each route through the authenticated desktop client', async (context) => {
  const originalWindow = globalThis.window;
  const calls = [];
  context.after(() => { globalThis.window = originalWindow; _testing.reset(); });
  shell();
  _testing.inject({ fetch: async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json({ connected: true, root: '/folder', pending: false, review_token: 'review', rows: [], text: '', revision: 'r1' });
  } });

  assert.deepEqual(await folderStatus(project), { connected: true, root: '/folder', pending: false, review_token: 'review', rows: [], text: '', revision: 'r1' });
  await chooseFolder(project);
  await disconnectFolder(project);
  await checkFolder(project);
  await applyFolder(project, ['a.tex'], 'toTarget', 'review-token', 'Reviewed', ['gone.tex'], ['conflict.tex']);
  await readFolderFile(project, 'a.tex', 'review-token');
  await readFolderIgnore(project);
  await saveFolderIgnore(project, '*.tmp\n', 'ignore-rev');
  await retryFolder(project, "saved-operation");
  await disconnectFolder(project, "confirmed-selection");

  assert.deepEqual(calls.map(({ url }) => url.replace('http://desktop/librepaper/local/folders/', '')), [
    'status', 'choose', 'disconnect', 'check', 'apply', 'file', 'ignore/read', 'ignore/save', 'retry', 'disconnect',
  ]);
  for (const { options } of calls) {
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    assert.equal(JSON.parse(options.body).project, project);
  }
  assert.deepEqual(JSON.parse(calls[2].options.body), { project });
  assert.deepEqual(JSON.parse(calls[9].options.body), { project, unlink_token: "confirmed-selection" });
  assert.deepEqual(JSON.parse(calls[4].options.body), {
    project,
    review_token: 'review-token',
    paths: ['a.tex'],
    direction: 'toTarget',
    message: 'Reviewed',
    reviewed_deletions: ['gone.tex'],
    leave: ['conflict.tex'],
  });
  assert.deepEqual(JSON.parse(calls[5].options.body), { project, path: 'a.tex', review_token: 'review-token' });
  assert.deepEqual(JSON.parse(calls[7].options.body), { project, text: '*.tmp\n', revision: 'ignore-rev' });
  assert.deepEqual(JSON.parse(calls[8].options.body), { project, pending_id: "saved-operation" });
});

test('folder adapter refuses a desktop app older than the folder protocol', async (context) => {
  const originalWindow = globalThis.window;
  context.after(() => { globalThis.window = originalWindow; _testing.reset(); });
  shell('3.6.0');
  let requested = false;
  _testing.inject({ fetch: async () => { requested = true; return Response.json({}); } });
  await assert.rejects(folderStatus(project), (error) => error.name === 'DesktopFeatureOutdated');
  assert.equal(requested, false);
});

test('connectBranch posts only the fields it is given', async (context) => {
  const originalWindow = globalThis.window;
  const bodies = [];
  context.after(() => { globalThis.window = originalWindow; _testing.reset(); });
  shell('3.8.0');
  _testing.inject({ fetch: async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({ connected: true });
  } });

  await connectBranch(project, { folder: true });
  await connectBranch(project, { branch: 'draft' });
  await connectBranch(project);
  assert.deepEqual(bodies, [{ project, folder: true }, { project, branch: 'draft' }, { project }]);
});

test('branch adapter sends each route through the authenticated desktop client', async (context) => {
  const originalWindow = globalThis.window;
  const calls = [];
  context.after(() => { globalThis.window = originalWindow; _testing.reset(); });
  shell('3.8.0');
  _testing.inject({ fetch: async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json({ connected: true });
  } });

  await branchStatus(project);
  await connectBranch(project, { url: 'https://example.com/a.git' });
  await connectBranch(project, { url: 'https://example.com/a.git', branch: 'draft' });
  await listBranches(project);
  await disconnectBranch(project);
  await checkBranch(project);
  await readBranchFile(project, 'a.tex', 'review-token');
  await applyBranch(project, ['a.tex'], 'toTarget', 'review-token', 'Reviewed', ['gone.tex'], ['conflict.tex']);
  await retryBranch(project, 'saved-operation');

  assert.deepEqual(calls.map(({ url }) => url.replace('http://desktop/librepaper/local/branch/', '')), [
    'status', 'connect', 'connect', 'branches', 'disconnect', 'check', 'file', 'apply', 'retry',
  ]);
  for (const { options } of calls) {
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    assert.equal(JSON.parse(options.body).project, project);
  }
  assert.deepEqual(JSON.parse(calls[1].options.body), { project, url: 'https://example.com/a.git' });
  assert.deepEqual(JSON.parse(calls[2].options.body), { project, url: 'https://example.com/a.git', branch: 'draft' });
  assert.deepEqual(JSON.parse(calls[6].options.body), { project, path: 'a.tex', review_token: 'review-token' });
  assert.deepEqual(JSON.parse(calls[7].options.body), {
    project, review_token: 'review-token', paths: ['a.tex'], direction: 'toTarget',
    message: 'Reviewed', reviewed_deletions: ['gone.tex'], leave: ['conflict.tex'],
  });
  assert.deepEqual(JSON.parse(calls[8].options.body), { project, pending_id: 'saved-operation' });
});
