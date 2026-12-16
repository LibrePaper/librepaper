import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { history, undo, redo } from "prosemirror-history";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const fixtures = [
  ["latex", String.raw`\begin{document}
Before. \textbf{outer \textit{target-SEED}} after.
\mystery{neighbor {kept}}
\end{document}`, "target-SEED"],
  ["typst", "Before. *outer _target-SEED_* after.\n\n#unknown[neighbor [kept]]", "target-SEED"],
  ["markdown", "Before. **outer *target-SEED*** after.\n\n[malformed neighbor](kept", "target-SEED"],
  ["quarto", "---\ntitle: Seeded fidelity\n---\n\nBefore. **outer *target-SEED*** after.\n\n[malformed neighbor](kept", "target-SEED"],
];

function docFor(source, format) { return schema.nodeFromJSON(parse(source, format)); }

function locate(doc, needle) {
  let hit;
  doc.descendants((node, pos) => {
    if (!hit && node.isText) {
      const at = node.text.indexOf(needle);
      if (at >= 0) hit = { from: pos + at, to: pos + at + needle.length };
    }
  });
  assert.ok(hit, `fixture must expose target ${needle} as editable text`);
  return hit;
}

function applyPlan(state, source, format, tr) {
  const after = state.apply(tr);
  const result = planTransaction({
    before: state, after, source, format,
    map: createPositionMap(docFor(source, format), source, format),
    transactions: [tr],
  });
  assert.equal(typeof result.reason, "undefined", `${format} planner must accept seeded edit`);
  assert.equal(typeof result.source, "string", `${format} planner must return source`);
  return { after, result };
}

function replaceOnce(source, from, to, insert) {
  assert.equal(source.slice(from, to).length, to - from, "expected source range is valid");
  return source.slice(0, from) + insert + source.slice(to);
}

test("seeded nested edits preserve exact neighboring source through planner, collaboration, undo and redo", () => {
  let total = 0;
  for (const [format, template, token] of fixtures) {
    let seed = 0xf1de26 ^ format.length * 0x9e3779b1;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let trial = 0; trial < 32; trial++) {
      const suffix = (random() >>> 0).toString(36).padStart(7, "0").slice(-7);
      const target = `target-${suffix}`;
      const original = template.replace(token, target);
      const start = original.indexOf(target);
      assert.notEqual(start, -1, `${format} fixture includes unique target`);
      assert.equal(original.indexOf(target, start + 1), -1, `${format} target is unique`);
      const initialDoc = docFor(original, format);
      initialDoc.check();
      assert.equal(serialize(initialDoc.toJSON(), format), original, `${format} trial ${trial} exact initial bytes`);
      const state = EditorState.create({ schema, doc: initialDoc, plugins: [history()] });
      const targetPos = locate(state.doc, target);

      // A randomized interior replacement exercises nested inline ownership.
      const offset = random() % target.length;
      const old = target[offset];
      const next = String.fromCharCode(97 + random() % 26);
      const replacement = next === old ? (next === "z" ? "y" : String.fromCharCode(next.charCodeAt(0) + 1)) : next;
      const expectedLocal = replaceOnce(original, start + offset, start + offset + 1, replacement);
      const local = applyPlan(state, original, format, state.tr.insertText(replacement, targetPos.from + offset, targetPos.from + offset + 1));
      assert.equal(local.result.source, expectedLocal, `${format} trial ${trial} writes only chosen target byte`);
      assert.equal(serialize(docFor(expectedLocal, format).toJSON(), format), expectedLocal, `${format} trial ${trial} reparses local source exactly`);

      // Simulate a peer inserting after the nested phrase; it is excluded from undo history.
      const peerMarker = `peer-${suffix}`;
      const currentTarget = `target-${suffix}`.slice(0, offset) + replacement + `target-${suffix}`.slice(offset + 1);
      const remoteSourceAt = expectedLocal.indexOf(currentTarget) + currentTarget.length;
      const expectedRemote = replaceOnce(expectedLocal, remoteSourceAt, remoteSourceAt, ` ${peerMarker}`);
      const peerPos = locate(local.after.doc, currentTarget).to;
      const peerTr = local.after.tr.insertText(` ${peerMarker}`, peerPos).setMeta("addToHistory", false);
      const peer = applyPlan(local.after, expectedLocal, format, peerTr);
      assert.equal(peer.result.source, expectedRemote, `${format} trial ${trial} peer edit has exact expected bytes`);
      assert(expectedRemote.includes("neighbor"), `${format} trial ${trial} malformed/unknown neighbor remains present`);
      assert.equal(serialize(docFor(expectedRemote, format).toJSON(), format), expectedRemote, `${format} trial ${trial} reparses concurrent source exactly`);

      let undoTr;
      assert(undo(peer.after, tr => { undoTr = tr; }), `${format} trial ${trial} local undo exists`);
      const undone = applyPlan(peer.after, expectedRemote, format, undoTr);
      const expectedUndo = original.slice(0, start) + original.slice(start, start + target.length) + ` ${peerMarker}` + original.slice(start + target.length);
      assert.equal(undone.result.source, expectedUndo, `${format} trial ${trial} undo restores local target and retains peer bytes`);
      assert.equal(serialize(docFor(expectedUndo, format).toJSON(), format), expectedUndo, `${format} trial ${trial} undo reparses exactly`);

      let redoTr;
      assert(redo(undone.after, tr => { redoTr = tr; }), `${format} trial ${trial} local redo exists`);
      const redone = applyPlan(undone.after, expectedUndo, format, redoTr);
      const expectedRedo = expectedLocal.slice(0, start + target.length) + ` ${peerMarker}` + expectedLocal.slice(start + target.length);
      assert.equal(redone.result.source, expectedRedo, `${format} trial ${trial} redo reapplies only local edit`);
      assert.equal(serialize(docFor(expectedRedo, format).toJSON(), format), expectedRedo, `${format} trial ${trial} redo reparses exactly`);
      total++;
    }
  }
  assert.equal(total, fixtures.length * 32, "every format and seeded trial exercised non-vacuously");
});
