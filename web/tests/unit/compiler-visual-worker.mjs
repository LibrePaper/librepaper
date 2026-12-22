// The Visual worker checks a fetched module against the digest in its address
// before it compiles, and a failed check ends the compile with no page.
import assert from "node:assert/strict";
import test from "node:test";
import { sha256Hex } from "../../src/lib/digest.js";

const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const digest = await sha256Hex(bytes);
const answer = () => ({ ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer });

test("the Visual worker refuses module bytes that do not match the address", async (t) => {
  const posted = [];
  const realFetch = globalThis.fetch;
  const realInstantiate = WebAssembly.instantiate;
  let instantiated = 0;
  globalThis.self = { postMessage: (message) => posted.push(message) };
  globalThis.fetch = async () => answer();
  WebAssembly.instantiate = (...args) => { instantiated++; return realInstantiate(...args); };
  t.after(() => {
    globalThis.fetch = realFetch;
    WebAssembly.instantiate = realInstantiate;
    delete globalThis.self;
  });
  await import("../../src/lib/compiler-visual/worker.js");
  const request = (id, address) => globalThis.self.onmessage({ data: { id, wasm: address, route: "typst",
    main: "a.typ", texts: { "a.typ": "= A" } } });
  const settled = async (count) => {
    for (let i = 0; i < 200 && posted.length < count; i++) await new Promise(resolve => setTimeout(resolve, 5));
  };

  request(1, `https://mirror.example/wasm/${"0".repeat(64)}/typst.wasm`);
  await settled(1);
  assert.deepEqual(posted.at(-1), { id: 1, page: null });
  assert.equal(instantiated, 0, "a mismatched module is never compiled");

  // With the right digest the bytes reach the compiler, which rejects this empty module.
  request(2, `https://mirror.example/wasm/${digest}/typst.wasm`);
  await settled(2);
  assert.deepEqual(posted.at(-1), { id: 2, page: null });
  assert.equal(instantiated, 1);
});
