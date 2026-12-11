import { gitMoves } from "./git-moves.js";

/** What the rail says about the Git panel. `state` is the connection's state, or null.
 * @param {any} state
 * @returns {{ incoming: number, outgoing: number, merging: boolean }} */
export function gitBadge(state) {
  const nothing = { incoming: 0, outgoing: 0, merging: false };
  const status = state?.status;
  if (!state?.loaded || !status?.connected || !status.signed_in || status.first_sync) return nothing;
  const moves = gitMoves(state.check, Boolean(status.local));
  return {
    incoming: moves?.known ? moves.incoming.length : 0,
    outgoing: moves?.known ? moves.outgoing.length : 0,
    merging: Boolean(status.merging),
  };
}
