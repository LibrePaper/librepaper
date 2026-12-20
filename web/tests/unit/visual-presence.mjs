import assert from "node:assert/strict";
import { test } from "node:test";
import { EphemeralStore, LoroDoc } from "loro-crdt";
import { publishVisualSelection, visualPeers } from "../../src/lib/visual-presence.js";

function setup(t) {
  const doc = new LoroDoc();
  const text = doc.getText("first");
  const other = doc.getText("second");
  text.insert(0, "a😀bcde");
  other.insert(0, "another file");
  doc.commit();

  const ephemeral = new EphemeralStore(30000);
  t.after(() => ephemeral.destroy());
  const session = { doc, ephemeral, textOf: (id) => doc.getText(id) };
  const remote = new LoroDoc();
  remote.import(doc.export({ mode: "snapshot" }));
  const user = { name: "Ada", colorClassName: "user-color-336699" };
  return { session, remote, user, text };
}

test("visual peers resolve backward UTF-16 selections and exclude local and other-file cursors", (t) => {
  const { session, remote, user, text } = setup(t);
  const { doc, ephemeral } = session;
  const otherPeer = new LoroDoc();
  otherPeer.import(doc.export({ mode: "snapshot" }));
  publishVisualSelection(doc, text, ephemeral, { anchor: 1, head: 1 }, user);
  publishVisualSelection(otherPeer, otherPeer.getText("second"), ephemeral, { anchor: 2, head: 2 }, user);
  publishVisualSelection(remote, remote.getText("first"), ephemeral, { anchor: 6, head: 3 }, user);

  assert.deepEqual(visualPeers(session, "first"), [
    { peer: remote.peerIdStr, anchor: 6, head: 3, ...user },
  ]);
});

test("visual peers resolve current text positions and drop deleted cursor records", (t) => {
  const { session, remote, user, text } = setup(t);
  const remoteText = remote.getText("first");
  publishVisualSelection(remote, remoteText, session.ephemeral, { anchor: 4, head: 4 }, user);
  assert.deepEqual(visualPeers(session, "first"), [
    { peer: remote.peerIdStr, anchor: 4, head: 4, ...user },
  ]);

  text.insert(0, "xy");
  session.doc.commit();
  assert.deepEqual(visualPeers(session, "first"), [
    { peer: remote.peerIdStr, anchor: 6, head: 6, ...user },
  ]);

  publishVisualSelection(remote, remoteText, session.ephemeral, null, user);
  assert.deepEqual(visualPeers(session, "first"), []);
});
