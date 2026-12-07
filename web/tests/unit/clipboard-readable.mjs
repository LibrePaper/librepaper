// Whether the clipboard can be read for Paste.
import assert from "node:assert/strict";
import { clipboardReadable } from "../../src/lib/clipboard-readable.js";

/* ---------------------------------------------------- the clipboard's answer */

const readable = { clipboard: { readText: async () => "" } };

assert.equal(await clipboardReadable({}), false, "no clipboard API at all");
assert.equal(await clipboardReadable({ clipboard: {} }), false, "a clipboard without readText");
assert.equal(await clipboardReadable(readable), true, "readText and no permission API: readable");
assert.equal(
  await clipboardReadable({ ...readable, permissions: { query: async () => ({ state: "granted" }) } }),
  true,
  "granted",
);
assert.equal(
  await clipboardReadable({ ...readable, permissions: { query: async () => ({ state: "prompt" }) } }),
  true,
  "prompt: the read asks",
);
assert.equal(
  await clipboardReadable({ ...readable, permissions: { query: async () => ({ state: "denied" }) } }),
  false,
  "denied greys Paste",
);
assert.equal(
  await clipboardReadable({ ...readable, permissions: { query: async () => { throw new TypeError("unsupported"); } } }),
  true,
  "a browser that does not answer the query is taken as readable",
);
