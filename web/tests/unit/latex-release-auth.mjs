import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { authenticatedRelease, _testing } from "../../src/lib/latex/release-auth.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  const bytes = new TextEncoder().encode('{ "format": 2 }');
  _testing.inject({ digest: digest(bytes) });
  assert.deepEqual(await authenticatedRelease(new Response(bytes)), { format: 2 });
  await assert.rejects(authenticatedRelease(new Response('{"format":2}')), /integrity/);
  await assert.rejects(authenticatedRelease(new Response('invalid json')), /integrity/);
  const malformed = Uint8Array.of(0x22, 0xff, 0x22);
  _testing.inject({ digest: digest(malformed) });
  await assert.rejects(authenticatedRelease(new Response(malformed)), TypeError);
  const invalidJson = new TextEncoder().encode('{');
  _testing.inject({ digest: digest(invalidJson) });
  await assert.rejects(authenticatedRelease(new Response(invalidJson)), SyntaxError);
} finally {
  _testing.reset();
}
