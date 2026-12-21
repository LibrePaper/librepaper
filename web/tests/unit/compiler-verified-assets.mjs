import test from "node:test";
import assert from "node:assert/strict";
import { sha256Hex } from "../../src/lib/digest.js";
import { verifiedAsset } from "../../src/lib/compiler-visual/verified-assets.js";

test("verifiedAsset reuses a private snapshot for unchanged loader bytes", async () => {
  const input = Uint8Array.of(1, 2, 3);
  const digest = await sha256Hex(input);
  const first = await verifiedAsset(input, digest);
  const second = await verifiedAsset(input, digest);
  assert.ok(first);
  assert.strictEqual(second, first);
  assert.notStrictEqual(first, input);
});

test("verifiedAsset detects mutation and refuses the stale digest", async () => {
  const input = Uint8Array.of(4, 5, 6);
  const digest = await sha256Hex(input);
  const first = await verifiedAsset(input, digest);
  input[0] = 99;
  assert.equal(await verifiedAsset(input, digest), null);
  assert.equal(first[0], 4);
});

test("verifiedAsset re-verifies when the digest changes", async () => {
  const input = Uint8Array.of(7, 8, 9);
  const firstDigest = await sha256Hex(input);
  const first = await verifiedAsset(input, firstDigest);
  input[2] = 10;
  const secondDigest = await sha256Hex(input);
  const second = await verifiedAsset(input, secondDigest);
  assert.ok(first && second);
  assert.notStrictEqual(second, first);
  assert.deepEqual([...second], [7, 8, 10]);
  assert.equal(await verifiedAsset(input, firstDigest), null);
});
