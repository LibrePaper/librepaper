// Node side of crates/librepaper-document/tests/loro.rs. It receives a
// history and its plain-string oracle, then writes independent Loro exports.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LoroDoc, LoroText } from "loro-crdt";
import { createAnchor, resolveAnchors, statusOf } from "../../src/lib/anchors.js";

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

function roundTrip({ seed, steps, snapshot }) {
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
}

function observe(doc) {
  const current = files(doc);
  const anchors = Object.keys(current).sort().map(id => resolveAnchors(doc, id)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(anchor => ({ ...anchor, status: statusOf(doc, anchor) })));
  return { files: current, anchors };
}

function concurrent({ seed, initial, rounds, snapshot }) {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  for (const [id, file] of Object.entries(initial.files)) {
    apply(doc, { kind: "create", id, ...file });
  }
  doc.commit();
  for (const [id, { text }] of Object.entries(initial.files)) {
    assert.ok(createAnchor(doc, id, `initial-${id}`, 0, text.length, {
      exact: text, prefix: "", suffix: "",
    }), `initial anchor for seed ${seed}, file ${id}`);
  }
  doc.commit();
  assert.deepEqual(observe(doc), initial, `initial state for seed ${seed}`);
  const cuts = [doc.oplogFrontiers()];
  for (const [step, { id, edits, cut, expected, historical }] of rounds.entries()) {
    const replay = `LIBREPAPER_LORO_SEED=${seed} cargo test -p librepaper-document --test loro concurrent_loro_edits_and_historical_anchors_match -- --ignored`;
    const context = `seed ${seed} step ${step}, cut ${cut}\nReplay with ${replay}`;
    try {
      const before = doc.oplogFrontiers();
      const from = doc.oplogVersion();
      const updates = edits.map(({ peer, at, delete: length, insert }) => {
        const branch = doc.forkAt(before);
        branch.setPeerId(peer);
        if (length) {
          const body = branch.getMap("files").get(id).toString();
          const to = at + length;
          assert.ok(createAnchor(branch, id, `${step}-${peer}`, at, to, {
            exact: body.slice(at, to), prefix: body.slice(0, at), suffix: body.slice(to),
          }));
          branch.commit();
        }
        apply(branch, { kind: "edit", id, at, delete: length, insert });
        branch.commit();
        cuts.push(branch.oplogFrontiers());
        return branch.export({ mode: "update", from });
      });
      for (const update of updates.reverse()) doc.import(update);
      cuts.push(doc.oplogFrontiers());
      assert.deepEqual(observe(doc), expected, "merged state");
      assert.deepEqual(observe(doc.forkAt(cuts[cut])), historical, "historical state");
      if (step === rounds.length - 1) {
        const restored = new LoroDoc();
        restored.import(Uint8Array.from(snapshot));
        assert.deepEqual(observe(restored), expected, "Rust snapshot state");
      }
    } catch (error) {
      throw new Error(context, { cause: error });
    }
  }
}

const histories = JSON.parse(readFileSync(0, "utf8"));
if (process.argv[2] === "--concurrent") {
  histories.forEach(concurrent);
} else {
  process.stdout.write(JSON.stringify(histories.map(roundTrip)));
}
