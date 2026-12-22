import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dispatchSourceChange, prepareSourceChange, projectSnapshot } from "../../src/lib/dropbox/project.js";

test("text imports keep unchanged text outside the checked patches", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({}) };
  };
  try {
    const before = new TextEncoder().encode("Résumé\nKeep this paragraph.\nOld sentence.\nEnding\n");
    const after = new TextEncoder().encode("Résumé\r\nKeep this paragraph.\r\nNew sentence.\r\nEnding\r\n");
    const payload = await prepareSourceChange("sample", [{
      path: "paper.md",
      action: "import",
      local: { kind: "text", hash: "remote-base", serverHash: "server-base", bytes: before },
      remote: { kind: "text", bytes: after },
    }]);
    const request = JSON.parse(payload);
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
    const { files } = await projectSnapshot("sample");
    assert.equal(files.length, 1);
    assert.equal(files[0].blocked, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("binary imports upload bytes and add a checked binary change", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({}) };
  };
  try {
    const bytes = new Uint8Array([0, 1, 2, 255]);
    const payload = await prepareSourceChange("sample", [{
      path: "figures/image.png",
      action: "import",
      local: null,
      remote: { kind: "asset", bytes },
    }]);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/assets$/);
    assert.equal(calls[0].options.method, "PUT");
    const request = JSON.parse(payload);
    assert.equal(request.change.put_binary.length, 1);
    assert.equal(request.change.put_binary[0].path, "figures/image.png");
    assert.equal(request.change.put_binary[0].expect, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a source change that changes nothing prepares no request", async () => {
  const text = new TextEncoder().encode("Same\n");
  const payload = await prepareSourceChange("sample", [{
    path: "paper.md", action: "import",
    local: { kind: "text", hash: "h", bytes: text }, remote: { kind: "text", bytes: text },
  }]);
  assert.equal(payload, null);
});

test("a rejected change is final and an ambiguous one keeps its request", async () => {
  const originalFetch = globalThis.fetch;
  const attempt = { request: null, refusal: null };
  const request = { payload: "{}" };
  try {
    globalThis.fetch = async () => new Response(null, { status: 504 });
    await assert.rejects(dispatchSourceChange("sample", request, "", attempt), { status: 504 });
    assert.equal(attempt.refusal, null);
    attempt.request = request;
    globalThis.fetch = async () => new Response(null, { status: 422 });
    await assert.rejects(dispatchSourceChange("sample", request, "", attempt), { status: 422 });
    assert.equal(attempt.request, null);
    assert.equal(attempt.refusal.status, 422);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function assetProject(digest, body) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url.includes("/project?")) return Response.json({ tree: { files: { "a.png": { kind: "asset", digest } } }, texts: {} });
    return new Response(body);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("a second snapshot of the same project downloads no asset", async () => {
  const bytes = new Uint8Array([9, 8, 7]);
  const scene = assetProject(digestOf(bytes), bytes);
  try {
    const first = await projectSnapshot("sample");
    const second = await projectSnapshot("sample");
    assert.equal(scene.calls.filter((url) => url.includes("/assets/")).length, 1);
    assert.deepEqual(second.files, first.files);
    assert.equal(first.files[0].size, 3);
    assert.equal("bytes" in first.files[0], false);
  } finally {
    scene.restore();
  }
});

test("a damaged asset download is refused", async () => {
  const scene = assetProject(digestOf(new Uint8Array([1, 2, 3, 4])), new Uint8Array([4, 3, 2, 1]));
  try {
    await assert.rejects(projectSnapshot("sample"), /damaged asset/);
  } finally {
    scene.restore();
  }
});
