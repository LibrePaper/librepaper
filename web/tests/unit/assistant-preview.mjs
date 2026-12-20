import assert from "node:assert/strict";
import { previewCandidate } from "../../src/lib/assistant-preview.js";
import { snapshotDigest } from "../../src/lib/projection-digest.js";

const tree = { main: "main.md", texts: { "main.md": "Before", "other.md": "Other" },
  files: { "main.md": { kind: "text", id: "main" }, "other.md": { kind: "text", id: "other" } },
  assets: {}, digests: {} };
const base_revision = await snapshotDigest(tree);

// The server always sends a candidate reference: a manifest plus the source
// files the agent client already fetched. There is no inline-edit path left
// to verify.
await assert.rejects(previewCandidate({ request: { base_revision, revision: "x" }, render: () => {} }), /Candidate reference is required/);

const longSource = "After";
const sourceHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(longSource)))]
  .map((byte) => byte.toString(16).padStart(2, "0")).join("");
const candidateManifest = {
  "main.md": { kind: "text", sha: sourceHash, size: new TextEncoder().encode(longSource).byteLength },
};
const referenced = { candidate_id: "candidate-1", base_revision, revision: "", main: "main.md", files: candidateManifest, texts: { "main.md": longSource } };
referenced.revision = await snapshotDigest({ main: "", texts: referenced.texts, files: referenced.files, digests: {} });
let compiled = 0;
const result = await previewCandidate({
  request: { candidate_id: referenced.candidate_id, base_revision, revision: referenced.revision, candidate: referenced },
  render: async (candidate) => { compiled++; assert.equal(candidate.texts["main.md"], longSource); return { html: "<p>After</p>", diagnostics: [] }; },
});
assert.equal(result.ok, true);
assert.equal(result.revision, referenced.revision);
assert.equal(referenced.texts["main.md"], longSource, "the candidate source is never mutated");

for (const invalid of [
  { candidate: { ...referenced, base_revision: "" }, base_revision: "", revision: referenced.revision },
  { candidate: referenced, base_revision, revision: "wrong candidate" },
  { candidate: { ...referenced, files: { "missing.md": candidateManifest["main.md"] } }, base_revision, revision: referenced.revision },
]) {
  await assert.rejects(previewCandidate({ request: invalid, render: () => { compiled++; } }));
}
assert.equal(compiled, 1, "invalid candidates never reach the compiler");

const failed = await previewCandidate({
  request: { candidate: referenced, base_revision, revision: referenced.revision },
  render: async () => ({ diagnostics: [{ severity: "error", file: "main.md", line: 1, message: "Bad syntax" }] }),
});
assert.equal(failed.ok, false);
assert.equal(failed.diagnostics[0].revision, referenced.revision);
assert.equal(failed.diagnostics[0].source, "After");

// A source edit during async hashing must not change what gets compiled.
let resume;
const wait = new Promise((resolve) => { resume = resolve; });
const running = previewCandidate({
  request: { candidate: referenced, base_revision, revision: referenced.revision },
  digest: async (captured) => { await wait; return snapshotDigest(captured); },
  render: async (candidate) => { assert.equal(candidate.texts["main.md"], longSource); return { html: "", diagnostics: [] }; },
});
referenced.texts["main.md"] = "Concurrent edit";
resume();
assert.equal((await running).ok, true);
referenced.texts["main.md"] = longSource;

// A candidate reference keeps the relay small even when one source file is
// larger than its 16 KiB control-frame budget. The browser renders the
// immutable manifest and source fetched by the agent client, independently of
// whatever the live editor contains now.
const bigSource = `${"large source ".repeat(2000)}\nAfter`;
const bigHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bigSource)))]
  .map((byte) => byte.toString(16).padStart(2, "0")).join("");
const bigManifest = {
  "main.md": { kind: "text", sha: bigHash, size: new TextEncoder().encode(bigSource).byteLength },
};
const bigReferenced = { candidate_id: "candidate-large", base_revision, revision: "", main: "main.md", files: bigManifest, texts: { "main.md": bigSource } };
bigReferenced.revision = await snapshotDigest({ main: "", texts: bigReferenced.texts, files: bigReferenced.files, digests: {} });
const bigResult = await previewCandidate({
  request: { candidate_id: bigReferenced.candidate_id, base_revision, revision: bigReferenced.revision, candidate: bigReferenced },
  render: async (candidate) => { assert.equal(candidate.texts["main.md"], bigSource); return { html: "<p>large</p>", diagnostics: [] }; },
});
assert.equal(bigResult.ok, true);
assert.equal(bigResult.revision, bigReferenced.revision);
assert.ok(bigSource.length > 16 * 1024);

// Asset bytes gathered after the metadata request remain part of the same
// immutable candidate tree. A candidate render must not rebuild the tree and
// silently lose those bytes.
const assetBytes = new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3]);
const assetSha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", assetBytes))]
  .map((byte) => byte.toString(16).padStart(2, "0")).join("");
const assetCandidate = {
  candidate_id: "candidate-assets", base_revision, main: "main.md",
  files: {
    "main.md": { kind: "text", sha: bigHash, size: new TextEncoder().encode(bigSource).byteLength },
    "figure.png": { kind: "asset", sha: assetSha, size: assetBytes.byteLength },
  },
  texts: { "main.md": bigSource },
  revision: await snapshotDigest({ main: "", texts: { "main.md": bigSource }, files: {
    "main.md": { kind: "text", sha: bigHash, size: new TextEncoder().encode(bigSource).byteLength },
    "figure.png": { kind: "asset", sha: assetSha, size: assetBytes.byteLength },
  }, digests: { "figure.png": assetSha }, assets: { "figure.png": assetBytes } }),
};
const assetRequest = { candidate: assetCandidate, base_revision, revision: assetCandidate.revision };
const assetRevision = assetCandidate.revision;
await assert.rejects(previewCandidate({
  request: assetRequest,
  gather: async () => ({ assets: {}, urls: {} }),
  render: () => assert.fail("an incomplete candidate cannot render"),
}), /Document assets are unavailable/);

assetCandidate.dependency_hash = "candidate-dependencies";
assetCandidate.settings_hash = "candidate-settings";
const gatheredAssetResult = await previewCandidate({
  request: assetRequest,
  gather: async (digests) => {
    await Promise.resolve();
    assetCandidate.texts["main.md"] = "Concurrent edit";
    assetCandidate.files["figure.png"].sha = "another-figure";
    assetCandidate.dependency_hash = "another-dependency";
    assetCandidate.settings_hash = "another-setting";
    assetCandidate.revision = assetRequest.revision = "another-revision";
    assetCandidate.base_revision = assetRequest.base_revision = "another-base";
    assert.deepEqual(digests, { "figure.png": assetSha });
    return {
      assets: { "figure.png": assetBytes, "extra.png": assetBytes },
      urls: { "figure.png": "blob:figure", "extra.png": "blob:extra" },
    };
  },
  render: async (candidate) => {
    assert.equal(candidate.texts["main.md"], bigSource);
    assert.equal(candidate.files["figure.png"].sha, assetSha);
    assert.deepEqual(Object.keys(candidate.assets), ["figure.png"]);
    assert.deepEqual(Object.keys(candidate.urls), ["figure.png"]);
    assert.notEqual(candidate.assets["figure.png"], assetBytes);
    assert.deepEqual(candidate.assets["figure.png"], assetBytes);
    assert.equal(candidate.urls["figure.png"], "blob:figure");
    return { html: "<p>asset</p>", diagnostics: [] };
  },
});
assert.equal(gatheredAssetResult.ok, true);
assert.equal(gatheredAssetResult.revision, assetRevision);
assert.equal(gatheredAssetResult.base_revision, base_revision);
assert.equal(gatheredAssetResult.provenance.dependency_hash, "candidate-dependencies");
assert.equal(gatheredAssetResult.provenance.settings_hash, "candidate-settings");
console.log("assistant candidate preview checks passed");

{
  const stale = await previewCandidate({
    request: { candidate: referenced, base_revision, revision: referenced.revision },
    render: async () => ({ pdf: new Uint8Array(4), diagnostics: [], compiledTree: { main: "other.md", texts: {} } }),
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.output, "none");
  assert.equal(stale.diagnostics.length, 1);
  assert.equal(stale.diagnostics[0].severity, "error");
  assert.match(stale.diagnostics[0].message, /newer preview replaced this verification/);
}
