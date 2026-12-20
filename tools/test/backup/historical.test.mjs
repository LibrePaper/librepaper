import test from 'node:test';
import assert from 'node:assert/strict';
import { options } from './historical.mjs';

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
