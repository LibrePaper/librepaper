import assert from 'node:assert/strict';
import test from 'node:test';
import { draftComparison } from '../../web/src/lib/prosemirror-shared/draft-comparison.js';
const record = { kind: 'object', stale: true, draft: 'local edit', originalValue: 'old', baseSource: 'Before old after', owner: { pos: 8, value: 'old' } };
test('changed passage has file diff offsets and full current source', () => {
  const result = draftComparison(record, 'Before new after');
  assert.equal(result.current, 'Before new after');
  assert.equal(result.from, 7);
  assert.equal(result.to, 10);
  assert.equal(result.original, 'old');
  assert.equal(result.saved, 'local edit');
});
test('deleted passage has an empty interval at its former start', () => {
  const result = draftComparison(record, 'Before  after');
  assert.equal(result.from, 7);
  assert.equal(result.to, 7);
  assert.equal(result.current, 'Before  after');
});
test('repeated text does not select a matching quotation as an owner', () => {
  const result = draftComparison({ ...record, baseSource: 'old old old' }, 'old new old');
  assert.equal(result.current, 'old new old');
  assert.equal(result.from, 4);
  assert.equal(result.to, 7);
});
test('insertion and unchanged snapshots retain exact file offsets', () => {
  const inserted = draftComparison({ baseSource: 'abc' }, 'abXc');
  assert.equal(inserted.from, 2);
  assert.equal(inserted.to, 3);
  const unchanged = draftComparison(record, record.baseSource);
  assert.equal(unchanged.from, record.baseSource.length);
  assert.equal(unchanged.to, record.baseSource.length);
});
