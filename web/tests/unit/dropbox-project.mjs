import test from "node:test";
import assert from "node:assert/strict";
import { applyChanges, projectFiles } from "../../src/lib/dropbox/project.js";

function storage() {
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}

test("text imports keep unchanged text outside the checked patches", async () => {
  storage();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({}) };
  };
  try {
    const before = new TextEncoder().encode("Résumé\nKeep this paragraph.\nOld sentence.\nEnding\n");
    const after = new TextEncoder().encode("Résumé\r\nKeep this paragraph.\r\nNew sentence.\r\nEnding\r\n");
    await applyChanges("sample", [{
      path: "paper.md",
      action: "import",
      local: { kind: "text", hash: "remote-base", serverHash: "server-base", bytes: before },
      remote: { kind: "text", bytes: after },
    }]);
    const request = JSON.parse(calls.at(-1).options.body);
    assert.equal(request.change.dependencies[0].file_hash, "server-base");
    assert.equal(request.change.patches.length, 1);
    assert.equal(request.change.patches[0].exact, "Old");
    assert.equal(request.change.patches[0].replacement, "New");
    assert.equal(request.change.patches[0].start, new TextEncoder().encode("Résumé\nKeep this paragraph.\n").byteLength);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("project files mark paths with pending suggestions as blocked", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      tree: { files: { "paper.md": { kind: "text", digest: "server-hash" } } },
      texts: { "paper.md": "Body\n" },
      changes: [{ path: "paper.md", from: 0, to: 4 }],
    }),
  });
  try {
    const files = await projectFiles("sample");
    assert.equal(files.length, 1);
    assert.equal(files[0].blocked, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("binary imports upload bytes and add a checked binary change", async () => {
  storage();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({}) };
  };
  try {
    const bytes = new Uint8Array([0, 1, 2, 255]);
    await applyChanges("sample", [{
      path: "figures/image.png",
      action: "import",
      local: null,
      remote: { kind: "asset", bytes },
    }]);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/assets$/);
    assert.equal(calls[0].options.method, "PUT");
    const request = JSON.parse(calls[1].options.body);
    assert.equal(request.change.put_binary.length, 1);
    assert.equal(request.change.put_binary[0].path, "figures/image.png");
    assert.equal(request.change.put_binary[0].expect, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a lost source-change acknowledgement reuses only its matching operation key", async () => {
  storage();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (calls.length === 1) throw new Error("connection lost");
    if (calls.length === 2) return new Response(null, { status: 504 });
    return Response.json({});
  };
  const rows = [{ path: "new.md", action: "import", local: null, remote: { kind: "text", bytes: new TextEncoder().encode("Body\n"), rev: "r1" } }];
  const context = { accountId: "acct", folder: "/folder" };
  try {
    await assert.rejects(applyChanges("sample", rows, "", undefined, context), /connection lost/);
    await assert.rejects(applyChanges("sample", rows, "", undefined, context), { status: 504 });
    await applyChanges("sample", rows, "", "Other version", context);
    await applyChanges("sample", rows, "", undefined, context);
    const operations = calls.map(({ options }) => JSON.parse(options.body).operation);
    assert.equal(operations[0], operations[1]);
    assert.notEqual(operations[0], operations[2]);
    assert.equal(operations[0], operations[3]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
