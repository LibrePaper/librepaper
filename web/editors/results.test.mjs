import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createApi } from "./api.mjs";

const fixture = (name) => readFile(join(import.meta.dirname, "../tests/fixtures/quarto-results", name), "utf8");

test("publishResults splits a real Quarto render and PUTs the result record", async () => {
  const source = await fixture("u.qmd");
  const html = await fixture("u.html");
  const texts = new Map([["qmd-id", source], ["asset-id", "ignored"]]);
  const session = {
    list: () => [
      { id: "qmd-id", path: "u.qmd", kind: "text" },
      { id: "asset-id", path: "image.png", kind: "asset" },
    ],
    textOf: (id) => ({ toString: () => texts.get(id) || "" }),
  };
  let received;
  const api = createApi({
    session,
    slug: "demo project",
    request: async (path, init) => {
      received = { path, init };
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  await api.publishResults({ file: "u.qmd", source, html });
  assert.equal(received.path, "/api/documents/demo%20project/results");
  assert.equal(received.init.method, "PUT");
  const record = JSON.parse(received.init.body);
  assert.equal(record.path, "u.qmd");
  assert.equal(record.cells.length, 5);
});

test("publishResults rejects a stale source before making a PUT", async () => {
  const source = await fixture("u.qmd");
  const html = await fixture("u.html");
  const session = {
    list: () => [{ id: "qmd-id", path: "u.qmd", kind: "text" }],
    textOf: () => ({ toString: () => `${source}\nchanged` }),
  };
  let puts = 0;
  const api = createApi({
    session,
    slug: "demo",
    request: async () => { puts += 1; return new Response("{}", { status: 200 }); },
  });
  await assert.rejects(() => api.publishResults({ file: "qmd-id", source, html }), /source changed/);
  assert.equal(puts, 0);
});
