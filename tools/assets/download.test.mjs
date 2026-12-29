import assert from "node:assert/strict";
import test from "node:test";
import { downloadBytes } from "./download.mjs";

const url = "https://example.test/file.wasm";
const label = "file.wasm";
const bytes = Buffer.from("payload");
const ok = () => new Response(bytes, { status: 200, statusText: "OK" });
const status = (code, text) => new Response("nope", { status: code, statusText: text });

// Fake fetch: each call takes the next item; an Error item is thrown instead of returned.
function fakeFetch(...items) {
  const f = async () => {
    f.calls++;
    const item = items.shift();
    if (item instanceof Error) throw item;
    return item;
  };
  f.calls = 0;
  return f;
}

function fakeWait() {
  const waits = [];
  return { waits, wait: async (ms) => { waits.push(ms); } };
}

const quiet = (t) => t.mock.method(console, "error", () => {});

test("success on the first try returns the bytes and waits for nothing", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const fetch = fakeFetch(ok());
  assert.deepEqual(await downloadBytes(url, label, { fetch, wait }), bytes);
  assert.equal(fetch.calls, 1);
  assert.deepEqual(waits, []);
});

test("503 then 200 returns the bytes after one wait of 1000 ms", async (t) => {
  const error = quiet(t);
  const { waits, wait } = fakeWait();
  const fetch = fakeFetch(status(503, "Service Unavailable"), ok());
  assert.deepEqual(await downloadBytes(url, label, { fetch, wait }), bytes);
  assert.equal(fetch.calls, 2);
  assert.deepEqual(waits, [1000]);
  assert.deepEqual(error.mock.calls[0].arguments, [`${label}: ${url} -> 503 Service Unavailable; trying again in 1 s`]);
});

test("a rejected fetch with a cause is retried, then succeeds", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const fetch = fakeFetch(new TypeError("fetch failed", { cause: new Error("ECONNRESET") }), ok());
  assert.deepEqual(await downloadBytes(url, label, { fetch, wait }), bytes);
  assert.equal(fetch.calls, 2);
  assert.deepEqual(waits, [1000]);
});

test("a body that fails while being read is retried, then succeeds", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const broken = { ok: true, status: 200, statusText: "OK", arrayBuffer: async () => { throw new Error("aborted"); } };
  const fetch = fakeFetch(broken, ok());
  assert.deepEqual(await downloadBytes(url, label, { fetch, wait }), bytes);
  assert.equal(fetch.calls, 2);
  assert.deepEqual(waits, [1000]);
});

test("429 is retried, then succeeds", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const fetch = fakeFetch(status(429, "Too Many Requests"), ok());
  assert.deepEqual(await downloadBytes(url, label, { fetch, wait }), bytes);
  assert.equal(fetch.calls, 2);
  assert.deepEqual(waits, [1000]);
});

test("404 throws at once with the exact message and is not retried", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const fetch = fakeFetch(status(404, "Not Found"));
  await assert.rejects(downloadBytes(url, label, { fetch, wait }), { message: `${label}: ${url} -> 404 Not Found` });
  assert.equal(fetch.calls, 1);
  assert.deepEqual(waits, []);
});

test("503 every time makes 4 tries, waits 1000, 4000, 10000, then throws the 503", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const fetch = fakeFetch(status(503, "Service Unavailable"), status(503, "Service Unavailable"), status(503, "Service Unavailable"), status(503, "Service Unavailable"));
  await assert.rejects(downloadBytes(url, label, { fetch, wait }), { message: `${label}: ${url} -> 503 Service Unavailable` });
  assert.equal(fetch.calls, 4);
  assert.deepEqual(waits, [1000, 4000, 10000]);
});

test("a network failure every time names the cause in the message", async (t) => {
  quiet(t);
  const { waits, wait } = fakeWait();
  const failure = () => new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND github.com") });
  const fetch = fakeFetch(failure(), failure(), failure(), failure());
  await assert.rejects(downloadBytes(url, label, { fetch, wait }), { message: `${label}: ${url} -> getaddrinfo ENOTFOUND github.com` });
  assert.equal(fetch.calls, 4);
  assert.deepEqual(waits, [1000, 4000, 10000]);
});
