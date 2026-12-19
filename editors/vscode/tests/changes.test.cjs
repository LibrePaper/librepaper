const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const esbuild = require("esbuild");

function changes() {
  const built = esbuild.buildSync({
    entryPoints: [require.resolve("../src/changes.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

test("UTF-8 offsets round trip around astral characters", () => {
  const { utf16ToUtf8, utf8ToUtf16 } = changes();
  const text = "a😀éz";
  assert.equal(utf16ToUtf8(text, 1), 1);
  assert.equal(utf16ToUtf8(text, 3), 5);
  assert.equal(utf8ToUtf16(text, 5), 3);
  assert.equal(utf8ToUtf16(text, 2), 1);
});

test("replacement uses byte ranges and preserves line endings", () => {
  const { applyChange, normaliseLf, replacement } = changes();
  const before = normaliseLf("one\r\ntwo 😀\rthree");
  const after = "one\ntwo brave 😀\nthree";
  const patch = replacement(before, after);
  assert.equal(applyChange(before, patch), after);
  assert.equal(patch.start, Buffer.byteLength("one\ntwo "));
});

test("rebases queued typing onto the merged in-flight result", () => {
  const { rebaseQueued } = changes();
  assert.equal(rebaseQueued("one", "one!", "remote one"), "remote one!");
  assert.equal(rebaseQueued("a middle z", "a brave middle z", "remote a middle z"), "remote a brave middle z");
  assert.throws(() => rebaseQueued("abcdef", "abXYef", "abQef"), /Sync conflict/);
});
