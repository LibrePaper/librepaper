import assert from "node:assert/strict";
import test from "node:test";
import { gitBadge } from "../../src/lib/reader/git-badge.js";
import { gitMoves } from "../../src/lib/reader/git-moves.js";

const zero = { incoming: 0, outgoing: 0, merging: false };
const connected = { loaded: true, check: null, status: { connected: true, signed_in: true, local: false, merging: null, first_sync: false } };

test("the Git badge is empty when there is no connection state", () => {
  assert.deepEqual(gitBadge(null), zero);
  assert.deepEqual(gitBadge(undefined), zero);
});

test("the Git badge is empty until the connection state is loaded", () => {
  assert.deepEqual(gitBadge({ ...connected, loaded: false }), zero);
});

test("the Git badge is empty when the project is not connected", () => {
  assert.deepEqual(gitBadge({ ...connected, status: { ...connected.status, connected: false } }), zero);
});

test("the Git badge is empty when the person is not signed in", () => {
  assert.deepEqual(gitBadge({ ...connected, status: { ...connected.status, signed_in: false } }), zero);
});

test("the Git badge is empty while a first sync is pending", () => {
  assert.deepEqual(gitBadge({ ...connected, status: { ...connected.status, first_sync: true } }), zero);
});

test("the Git badge is marked while a merge is open", () => {
  const badge = gitBadge({ ...connected, status: { ...connected.status, merging: { conflicts: ["a.tex"] } } });
  assert.equal(badge.merging, true);
});

test("the Git badge counts the moves that gitMoves reports for the check", () => {
  const state = { ...connected, check: { ops: [] }, status: { ...connected.status, local: true } };
  const moves = gitMoves(state.check, true);
  const badge = gitBadge(state);
  assert.equal(badge.incoming, moves.known ? moves.incoming.length : 0);
  assert.equal(badge.outgoing, moves.known ? moves.outgoing.length : 0);
  assert.equal(badge.merging, false);
});

test("the Git badge counts nothing when no check is known", () => {
  assert.deepEqual(gitBadge(connected), zero);
});
