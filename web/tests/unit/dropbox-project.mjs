import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assetHash, dispatchSourceChange, prepareSourceChange, projectSnapshot } from "../../src/lib/dropbox/project.js";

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

test("pending suggestions mark a file without blocking its accepted text", async () => {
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
    assert.equal(files[0].suggested, true);
    assert.equal("blocked" in files[0], false);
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

test("a snapshot downloads no asset, and an asset is hashed only once", async () => {
  const bytes = new Uint8Array([9, 8, 7]);
  const digest = digestOf(bytes);
  const scene = assetProject(digest, bytes);
  try {
    const { files } = await projectSnapshot("sample");
    assert.deepEqual(files, [{ path: "a.png", kind: "asset", serverHash: digest }]);
    assert.equal(scene.calls.filter((url) => url.includes("/assets/")).length, 0);
    assert.equal(await assetHash("sample", "", digest), await assetHash("sample", "", digest));
    assert.equal(scene.calls.filter((url) => url.includes("/assets/")).length, 1);
  } finally {
    scene.restore();
  }
});

test("a damaged asset download is refused", async () => {
  const digest = digestOf(new Uint8Array([1, 2, 3, 4]));
  const scene = assetProject(digest, new Uint8Array([4, 3, 2, 1]));
  try {
    await assert.rejects(assetHash("sample", "", digest), /damaged asset/);
  } finally {
    scene.restore();
  }
});

/** Apply text patches to the original UTF-8 bytes, as the server does. */
function applyPatches(original, patches) {
  const chunks = [];
  let at = 0;
  for (const patch of patches) {
    assert.ok(patch.start >= at && patch.end >= patch.start);
    assert.equal(Buffer.from(original.subarray(patch.start, patch.end)).toString("utf8"), patch.exact);
    chunks.push(original.subarray(at, patch.start), Buffer.from(patch.replacement, "utf8"));
    at = patch.end;
  }
  chunks.push(original.subarray(at));
  return Buffer.concat(chunks);
}

async function importPatches(before, after) {
  const local = Buffer.from(before, "utf8");
  const payload = await prepareSourceChange("sample", [{
    path: "paper.md", action: "import",
    local: { kind: "text", hash: "h", bytes: new Uint8Array(local) },
    remote: { kind: "text", bytes: new Uint8Array(Buffer.from(after, "utf8")) },
  }]);
  return { local, patches: JSON.parse(payload).change.patches };
}

const BOM = "\ufeff";
for (const [name, before, after] of [
  ["on both sides", `${BOM}Hello world.\n`, `${BOM}Hello world. Added.\n`],
  ["in the project only", `${BOM}Héllo 漢字 𝑥 world.\n`, "Héllo 漢字 𝑥 world. Added.\r\n"],
  ["in Dropbox only", "Héllo 漢字 𝑥 world.\n", `${BOM}Héllo 漢字 𝑥 world. Añadido.\r\n`],
]) {
  test(`patches apply to the original bytes with a byte order mark ${name}`, async () => {
    const { local, patches } = await importPatches(before, after);
    assert.equal(applyPatches(local, patches).toString("utf8"), after.replaceAll("\r\n", "\n"));
  });
}

test("many scattered edits are turned into byte offsets in one pass", async () => {
  const line = (word, index) => `Línea ${index}: the ${word} stays here.\n`;
  const lines = (word) => Array.from({ length: 500 }, (_, index) => line(word, index)).join("");
  const encode = TextEncoder.prototype.encode;
  let encoded = 0;
  TextEncoder.prototype.encode = function (text) {
    encoded += text.length;
    return encode.call(this, text);
  };
  let result;
  try { result = await importPatches(lines("colour"), lines("color")); }
  finally { TextEncoder.prototype.encode = encode; }
  assert.equal(result.patches.length, 500);
  assert.equal(applyPatches(result.local, result.patches).toString("utf8"), lines("color"));
  assert.ok(encoded < 4 * result.local.length, `encoded ${encoded} characters`);
});
