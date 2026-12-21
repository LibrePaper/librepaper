import { sha256Hex } from "../digest.js";

const verified = new WeakMap();
const digestPattern = /^[a-f0-9]{64}$/i;

function equalBytes(left, right) {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Return a private, digest-verified snapshot of loader-owned bytes.
 *
 * The weak key prevents this helper from retaining a loader's buffers. The
 * snapshot is never the caller's mutable input, and mutation of that input is
 * detected before a cached result is reused.
 */
export async function verifiedAsset(bytes, digest) {
  if (!(bytes instanceof Uint8Array) || !digestPattern.test(String(digest))) return null;
  const expected = String(digest).toLowerCase();
  const prior = verified.get(bytes);
  if (prior?.digest === expected && equalBytes(bytes, prior.snapshot)) return prior.snapshot;
  const snapshot = bytes.slice();
  if ((await sha256Hex(snapshot)).toLowerCase() !== expected) return null;
  verified.set(bytes, { digest: expected, snapshot });
  return snapshot;
}
