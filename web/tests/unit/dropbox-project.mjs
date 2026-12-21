import test from "node:test";
import assert from "node:assert/strict";
import { applyChanges } from "../../src/lib/dropbox/project.js";

test("text imports keep unchanged text outside the checked patches", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({}) };
  };
  try {
    const before = new TextEncoder().encode("Intro\nKeep this paragraph.\nOld sentence.\nEnding\n");
    const after = new TextEncoder().encode("Intro\nKeep this paragraph.\nNew sentence.\nEnding\n");
    await applyChanges("sample", [{
      path: "paper.md",
      action: "import",
      local: { kind: "text", hash: "remote-base", serverHash: "server-base", bytes: before },
      remote: { kind: "text", bytes: after },
    }]);
    const request = JSON.parse(calls.at(-1).options.body);
    assert.equal(request.change.dependencies[0].file_hash, "server-base");
    assert.equal(request.change.patches.length, 1);
    assert.equal(request.change.patches[0].exact, "Old sentence.");
    assert.equal(request.change.patches[0].replacement, "New sentence.");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
