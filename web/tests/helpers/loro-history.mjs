// Node side of crates/librepaper-document/tests/loro.rs. It receives a
// history and its plain-string oracle, then writes independent Loro exports.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LoroDoc, LoroText } from "loro-crdt";

function files(doc) {
  const paths = doc.getMap("paths").toJSON();
  const texts = doc.getMap("files").toJSON();
  assert.deepEqual(Object.keys(paths).sort(), Object.keys(texts).sort());
  return Object.fromEntries(
    Object.entries(paths).map(([id, path]) => [id, { path, text: texts[id] }]),
  );
}

function apply(doc, { kind, id, path, text, at, delete: length, insert }) {
  const paths = doc.getMap("paths");
  const texts = doc.getMap("files");
  switch (kind) {
    case "create":
      paths.set(id, path);
      texts.setContainer(id, new LoroText()).insert(0, text);
      break;
    case "rename":
      paths.set(id, path);
      break;
    case "edit": {
      const body = texts.get(id);
      if (length) body.delete(at, length);
      if (insert) body.insert(at, insert);
      break;
    }
    default:
      assert.fail(`unexpected operation ${kind}`);
  }
}

const histories = JSON.parse(readFileSync(0, "utf8"));
const outputs = histories.map(({ seed, steps, snapshot }) => {
  const native = new LoroDoc();
  const replay = new LoroDoc();
  const updates = steps.map(({ operation, update, expected }, index) => {
    const from = native.oplogVersion();
    apply(native, operation);
    assert.deepEqual(files(native), expected, `JS operation for seed ${seed} step ${index}`);
    replay.import(Uint8Array.from(update));
    assert.deepEqual(files(replay), expected, `Rust update for seed ${seed} step ${index}`);
    return Array.from(native.export({ mode: "update", from }));
  });
  const restored = new LoroDoc();
  restored.import(Uint8Array.from(snapshot));
  assert.deepEqual(files(restored), steps.at(-1).expected, `Rust snapshot for seed ${seed}`);
  assert.equal(restored.oplogVersion().compare(replay.oplogVersion()), 0, `Rust version for seed ${seed}`);
  return { seed, updates, snapshot: Array.from(native.export({ mode: "snapshot" })) };
});
process.stdout.write(JSON.stringify(outputs));
