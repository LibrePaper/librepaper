import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = join(dirname(fileURLToPath(import.meta.url)), 'sync.sh');
const gitEnvironment = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const conflictingPull = `if [ "$1" = push ]; then
  printf '%s\\n' "$@" > "$CLI_LOG"
  exit 0
fi
echo 'conflict while syncing' >&2
exit 1`;

// The first push is refused, the pull succeeds and the second push goes through.
const refusedOnce = `echo "$1" >> "$CLI_LOG"
if [ "$1" = push ] && [ "$(grep -c push "$CLI_LOG")" -eq 1 ]; then
  echo 'Pull first.' >&2
  exit 1
fi
exit 0`;

function git(directory, ...args) {
  const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', env: gitEnvironment });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function setup({ divergent, merged = false, cli = conflictingPull }) {
  const root = await mkdtemp(join(tmpdir(), 'librepaper-sync-action-'));
  const repo = join(root, 'repo');
  const remote = join(root, 'remote.git');
  const mocks = join(root, 'bin');
  await mkdir(repo);
  await mkdir(mocks);
  git(root, 'init', '-q', '--bare', remote);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Sync test');
  git(repo, 'config', 'user.email', 'sync-test@example.invalid');
  await writeFile(join(repo, 'README'), 'base\n');
  git(repo, 'add', 'README');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  const project = git(repo, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'project version');
  git(repo, 'update-ref', 'refs/librepaper/main', merged ? base : project);
  git(repo, 'update-ref', 'refs/librepaper/state', base);
  git(repo, 'push', '-q', 'origin', 'refs/librepaper/main:refs/librepaper/main', 'refs/librepaper/state:refs/librepaper/state');

  let remoteSync = '';
  if (divergent) {
    const manual = git(repo, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'manual resolution');
    git(repo, 'push', '-q', 'origin', `${manual}:refs/heads/librepaper/sync`);
    remoteSync = manual;
  }

  await writeFile(join(mocks, 'curl'), `#!/bin/sh
checksum=0
for arg do case "$arg" in *.sha256) checksum=1 ;; esac; done
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then
    shift
    if [ "$checksum" = 1 ]; then
      case "\${CHECKSUM_MODE:-valid}" in
        missing) exit 22 ;;
        empty) : > "$1" ;;
        mismatch) echo bad > "$1" ;;
        *) printf '%s  archive\\n' e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 > "$1" ;;
      esac
    else : > "$1"; fi
    exit 0
  fi
  shift
done
exit 1
`);
  await writeFile(join(mocks, 'tar'), `#!/bin/sh
destination=
while [ "$#" -gt 0 ]; do
  if [ "$1" = -C ]; then shift; destination=$1; fi
  shift
done
mkdir -p "$destination/librepaper-x86_64-unknown-linux-musl"
cat > "$destination/librepaper-x86_64-unknown-linux-musl/librepaper" <<'CLI'
#!/bin/sh
${cli}
CLI
chmod +x "$destination/librepaper-x86_64-unknown-linux-musl/librepaper"
`);
  await writeFile(join(mocks, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_LOG"
case "$*" in
  'pr list '*) echo 7 ;;
esac
`);
  for (const name of ['curl', 'tar', 'gh']) await chmod(join(mocks, name), 0o755);
  const ghLog = join(root, 'gh.log');
  const cliLog = join(root, 'cli.log');
  return { root, repo, mocks, project, remoteSync, ghLog, cliLog };
}

function run(fixture, event = 'schedule', checksum = 'valid') {
  return spawnSync('bash', [script], {
    cwd: fixture.repo,
    encoding: 'utf8',
    env: {
      ...gitEnvironment,
      PATH: `${fixture.mocks}:${process.env.PATH}`,
      CHECKSUM_MODE: checksum,
      GH_LOG: fixture.ghLog,
      CLI_LOG: fixture.cliLog,
      PROJECT: 'https://example.invalid/docs/test',
      LIBREPAPER_TOKEN: 'test-token',
      LIBREPAPER_VERSION: 'test-release',
      BRANCH: 'main',
      GITHUB_EVENT_NAME: event,
    },
  });
}

test('preserves a manually advanced sync branch and explains recovery on divergence', async (t) => {
  const fixture = await setup({ divergent: true });
  t.after(() => rm(fixture.root, { recursive: true, force: true }));

  const result = run(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /check origin permissions and inspect the remote branch/i);
  assert.match(result.stderr, /merge that work into main through a pull request/i);
  assert.equal(git(fixture.repo, 'ls-remote', 'origin', 'refs/heads/librepaper/sync').split('\t')[0], fixture.remoteSync);
  await assert.rejects(readFile(fixture.ghLog));
});

test('pushes the project version and keeps the existing pull request comment behavior', async (t) => {
  const fixture = await setup({ divergent: false });
  t.after(() => rm(fixture.root, { recursive: true, force: true }));

  const result = run(fixture);
  assert.notEqual(result.status, 0); // The mocked pull reports the conflict that opens the PR.
  assert.equal(git(fixture.repo, 'ls-remote', 'origin', 'refs/heads/librepaper/sync').split('\t')[0], fixture.project);
  assert.match(await readFile(fixture.ghLog, 'utf8'), /pr comment 7/);
});

test('push events let the CLI derive bounded message and author values', async (t) => {
  const fixture = await setup({ divergent: false });
  t.after(() => rm(fixture.root, { recursive: true, force: true }));

  const result = run(fixture, 'push');
  assert.equal(result.status, 0, result.stderr);
  const args = await readFile(fixture.cliLog, 'utf8');
  assert.match(args, /^push\n/);
  assert.doesNotMatch(args, /--message|--author/);
});

test('a refused push with nothing to merge is retried instead of opening a pull request', async (t) => {
  const fixture = await setup({ divergent: false, merged: true, cli: refusedOnce });
  t.after(() => rm(fixture.root, { recursive: true, force: true }));

  const result = run(fixture, 'push');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(fixture.cliLog, 'utf8'), 'push\npull\npush\n');
  await assert.rejects(readFile(fixture.ghLog));
});

for (const mode of ['missing', 'empty', 'mismatch']) {
  test(`rejects ${mode} release checksum before running the CLI`, async (t) => {
    const fixture = await setup({ divergent: false });
    t.after(() => rm(fixture.root, { recursive: true, force: true }));
    const result = run(fixture, 'push', mode);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, mode === 'missing' ? /no checksum file/ : /SHA-256 mismatch/);
    await assert.rejects(readFile(fixture.cliLog));
  });
}
