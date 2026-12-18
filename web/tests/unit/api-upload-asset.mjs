import assert from "node:assert/strict";
import { KEY_HEADER, SHELL_HEADERS, uploadAsset } from "../../src/lib/api.js";

const response = (body, ok = true) => ({ ok, status: ok ? 200 : 413, json: async () => body });
const file = new Blob(["figure bytes"], { type: "image/png" });
const previousFetch = globalThis.fetch;
try {
  // A refused first check retries with the digest so an already stored asset
  // can still be referenced by a full project. Only then may the bytes PUT.
  {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/assets/check")) {
        return response(calls.length === 1
          ? { fits: false, scope: "owner", remainingBytes: 0 }
          : { fits: true });
      }
      return response({ sha: "digest", size: file.size });
    };
    assert.deepEqual(await uploadAsset("paper", file, "secret"), { sha: "digest", size: file.size });
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, "/api/documents/paper/assets/check");
    assert.equal(JSON.parse(calls[0].init.body).bytes, file.size);
    assert.deepEqual(calls[0].init.headers, { ...SHELL_HEADERS, [KEY_HEADER]: "secret", "content-type": "application/json" });
    assert.equal(JSON.parse(calls[1].init.body).bytes, file.size);
    assert.match(JSON.parse(calls[1].init.body).sha, /^[\da-f]{64}$/);
    assert.equal(calls[2].url, "/api/documents/paper/assets");
    assert.equal(calls[2].init.method, "PUT");
    assert.equal(calls[2].init.body, file);
    assert.equal(calls[2].init.headers[KEY_HEADER], "secret");
  }

  // When both checks refuse, the asset bytes never leave the browser.
  {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return response({ fits: false, scope: "owner", remainingBytes: 0 });
    };
    await assert.rejects(uploadAsset("paper", file, "secret"));
    assert.equal(calls.length, 2);
    assert.ok(calls.every(({ url }) => url.endsWith("/assets/check")));
  }

  // A failed quota check is fail closed: no asset PUT follows it.
  {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      throw new TypeError("offline");
    };
    await assert.rejects(uploadAsset("paper", file, "secret"), /Could not check the available storage/);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/assets/check"));
  }
} finally {
  globalThis.fetch = previousFetch;
}

console.log("api-upload-asset: quota preflight, duplicate retry, refusal, and network failure passed");
