// What a check says would move, in the panel's two-party terms: the project
// and the repository. Plain functions, no imports.

/** The files of one side of a move, as a check lists them.
 * @param {unknown} list
 * @returns {{ path: string, change: string }[]} */
const files = (list) => (Array.isArray(list) ? list.map((entry) => ({ path: String(entry?.path ?? ""), change: String(entry?.change ?? "") })) : []);

/** Joins two lists, keeping the first entry for each path.
 * @param {{ path: string, change: string }[]} first
 * @param {{ path: string, change: string }[]} second
 * @returns {{ path: string, change: string }[]} */
const union = (first, second) => {
  const seen = new Set();
  return [...first, ...second].filter((entry) => {
    if (seen.has(entry.path)) return false;
    seen.add(entry.path);
    return true;
  });
};

/** What a check says would move, in two-party terms.
 * incoming: the files the project would receive from the repository (Pull).
 * outgoing: the files the repository would receive from the project (Push).
 * known is false while there is no check, or a first sync is pending.
 * @param {any} check the connections/check answer, or null
 * @param {boolean} local whether the repository is a folder on this computer
 * @returns {{ known: boolean, incoming: { path: string, change: string }[], outgoing: { path: string, change: string }[] }} */
export function gitMoves(check, local) {
  // A failed remote fetch leaves no trustworthy comparison for this check.
  // In particular, do not turn the project and local branch sides into an
  // apparently complete comparison while origin's state is unknown.
  if (!local && check?.origin && typeof check.origin === "object" && "error" in check.origin) {
    return { known: false, incoming: [], outgoing: [] };
  }
  const known = Boolean(check) && !check.first_sync && Boolean(check.project || check.branch);
  // An origin that failed to answer says nothing about the remote's files.
  const origin = !local && check?.origin && typeof check.origin === "object" && !("error" in check.origin) ? check.origin : null;
  const incoming = union(files(check?.branch?.files), files(origin?.incoming_files));
  const outgoing = union(files(check?.project?.files), files(origin?.outgoing_files));
  return { known, incoming, outgoing };
}
