import { getCursorState } from "../../vendor/loro-codemirror/awareness.ts";
import { getCursorEphemeralKey, getUserEphemeralKey } from "../../vendor/loro-codemirror/ephemeral.ts";

export function localCursorUser(presence) {
  return {
    name: presence?.name || "Anonymous",
    colorClassName: typeof presence?.color === "string" && presence.color.startsWith("#")
      ? `user-color-${presence.color.slice(1).toLowerCase()}` : "",
  };
}

export function visualPeers(remote) {
  if (!remote || remote.isCheckout) return [];
  return Array.from(remote.remoteCursors, ([peer, cursor]) => {
    const user = remote.remoteUsers.get(peer);
    return { peer, anchor: cursor.anchor, head: cursor.head ?? cursor.anchor,
      name: user?.name ?? "", colorClassName: user?.colorClassName ?? "" };
  });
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
