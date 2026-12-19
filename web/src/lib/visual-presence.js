import { getCursorState } from "../../vendor/loro-codemirror/awareness.ts";
import { getCursorEffect, getCursorEphemeralKey, getUserEphemeralKey } from "../../vendor/loro-codemirror/ephemeral.ts";

export function localCursorUser(presence) {
  return {
    name: presence?.name || "Anonymous",
    colorClassName: typeof presence?.color === "string" && presence.color.startsWith("#")
      ? `user-color-${presence.color.slice(1).toLowerCase()}` : "",
  };
}

export function visualPeers(session, fileId) {
  const { doc, ephemeral } = session;
  if (!ephemeral || doc.isDetached()) return [];
  const text = session.textOf(fileId);
  if (!text) return [];

  const states = ephemeral.getAllStates();
  const cursorSuffix = "-cm-cursor";
  const peers = [];
  for (const [key, state] of Object.entries(states)) {
    if (!key.endsWith(cursorSuffix) || !state?.anchor) continue;
    const peer = key.slice(0, -cursorSuffix.length);
    if (peer === doc.peerIdStr) continue;
    let effect;
    try {
      effect = getCursorEffect(doc, text, peer, state)?.value;
    } catch {
      // A malformed or unresolvable cursor should not hide other peers.
      continue;
    }
    if (effect?.type !== "cursor") continue;
    const { anchor, head = anchor } = effect.cursor;
    const user = states[`${peer}-cm-user`];
    peers.push({ peer, anchor, head, name: user?.name ?? "", colorClassName: user?.colorClassName ?? "" });
  }
  return peers;
}

export function publishVisualSelection(doc, text, ephemeral, selection, user) {
  if (!ephemeral) return;
  if (!selection || doc.isDetached()) {
    ephemeral.delete(getCursorEphemeralKey(doc));
    return;
  }
  const cursor = getCursorState(doc, selection.anchor, selection.head, () => text);
  ephemeral.set(getCursorEphemeralKey(doc), cursor);
  ephemeral.set(getUserEphemeralKey(doc), user);
}
