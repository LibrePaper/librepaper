/**
 * What the orchestrator does with a row unless the user chooses otherwise.
 * A conflict is skipped until someone picks a side; a blocked row never moves.
 * @type {Readonly<Record<string, import("./contract.js").SyncAction | null>>}
 */
export const DEFAULT_ACTIONS = Object.freeze({
  import: "import",
  export: "export",
  deletedLocal: "deleteRemote",
  deletedRemote: "deleteLocal",
  conflict: "skip",
  blocked: null,
});

/** @typedef {{path: string, kind: import("./contract.js").SyncKind, local: any, remote: any}} ComparedRow */

/**
 * Compare a project and a target against their last shared hashes. Rows say
 * what differs; callers decide what to do about it.
 * @param {readonly import("./contract.js").SyncFile[]} project
 * @param {readonly import("./contract.js").SyncFile[]} remote
 * @param {Record<string, {hash: string}>} base
 * @returns {ComparedRow[]}
 */
export function compare(project = [], remote = [], base = {}) {
  const localByPath = index(project);
  const remoteByPath = index(remote);
  const livePaths = new Set([...localByPath.keys(), ...remoteByPath.keys()]);
  const paths = new Set([...livePaths, ...Object.keys(base)]);
  const blocked = new Set();
  /** @type {ComparedRow[]} */
  const rows = [];

  // A target that folds case cannot distinguish these paths, even when
  // the spellings came from opposite trees. Baseline-only paths are absent
  // from both trees and cannot collide with a live path.
  const spellings = new Map();
  for (const path of livePaths) {
    const key = path.normalize("NFC").toLowerCase();
    if (!spellings.has(key)) spellings.set(key, new Set());
    spellings.get(key).add(path);
  }
  for (const variants of spellings.values()) {
    if (variants.size < 2) continue;
    for (const path of variants) {
      blocked.add(path);
      rows.push({ path, kind: "blocked", local: localByPath.get(path) ?? null, remote: remoteByPath.get(path) ?? null });
    }
  }

  for (const path of paths) {
    if (blocked.has(path)) continue;
    const local = localByPath.get(path) ?? null;
    const other = remoteByPath.get(path) ?? null;
    const common = base[path]?.hash;
    /** @type {ComparedRow["kind"]} */
    let kind;

    if (local?.blocked || other?.blocked) kind = "blocked";
    else if (local && other && local.hash === other.hash) kind = "same";
    else if (!Object.hasOwn(base, path)) {
      if (local && other) kind = "conflict";
      else if (local) kind = "export";
      else if (other) kind = "import";
      else continue;
    } else if (!local && other) kind = other.hash === common ? "deletedLocal" : "conflict";
    else if (local && !other) kind = local.hash === common ? "deletedRemote" : "conflict";
    else if (!local && !other) kind = "same";
    else if (local.hash === common) kind = "import";
    else if (other.hash === common) kind = "export";
    else kind = "conflict";
    rows.push({ path, kind, local, remote: other });
  }

  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

/** @typedef {import("./contract.js").SyncRow} SyncRow */
/** @typedef {import("./contract.js").SyncAction} SyncAction */
/** @typedef {import("./contract.js").SyncChoices} SyncChoices */
/** @typedef {import("./contract.js").SyncDirection} SyncDirection */

/** Resolve a row by choosing the project version, target version, or skip.
 * @param {SyncRow} row
 * @param {string} side
 * @returns {SyncAction | null}
 */
export function resolve(row, side) {
  if (!row || row.kind === "blocked") return null;
  if (side === "skip") return "skip";
  /** @type {SyncAction} */
  let action;
  if (side === "local") action = row.local ? "export" : "deleteRemote";
  else if (side === "remote") action = row.remote ? "import" : "deleteLocal";
  else throw new TypeError("side must be 'local', 'remote', or 'skip'");
  return allows(row, action) ? action : null;
}

function index(entries) {
  return new Map(entries.map((entry) => [entry.path, entry]));
}

/** @param {SyncRow} row @param {string} action */
function allows(row, action) {
  switch (action) {
    case "import": return !!row.remote;
    case "export": return !!row.local;
    case "deleteLocal": return !!row.local && !row.remote && !row.emptyTarget;
    case "deleteRemote": return !!row.remote && !row.local;
    default: return false;
  }
}

/** @param {SyncRow} row */
function isConflict(row) {
  return row.kind === "conflict" || row.kind === "deletedLocal" || row.kind === "deletedRemote";
}

/** @param {string | null | undefined} action */
export function isDeletion(action) {
  return action === "deleteLocal" || action === "deleteRemote";
}

/** @param {SyncRow} row @param {string} action */
export function canSelect(row, action) {
  if (!row || row.kind === "blocked") return false;
  if (action === "skip") return true;
  return (row.action === action || isConflict(row)) && allows(row, action);
}

/** @param {SyncDirection | string} direction @param {string} action */
export function inDirection(direction, action) {
  if (direction === "toProject") return action === "import" || action === "deleteLocal";
  if (direction === "toTarget") return action === "export" || action === "deleteRemote";
  return false;
}

/** @param {SyncChoices} choices @returns {Map<string, SyncAction | null>} */
export function choiceMap(choices) {
  if (Array.isArray(choices)) {
    return new Map(choices.map(({ path, action }) => [path, action]));
  }
  return new Map(/** @type {ReadonlyMap<string, SyncAction | null>} */ (choices));
}

/**
 * Copy the choices after resolving one conflict or all eligible conflicts.
 * @param {readonly SyncRow[]} rows
 * @param {SyncChoices} choices
 * @param {string} side
 * @param {string} [path]
 */
export function choose(rows, choices, side, path) {
  const next = choiceMap(choices);
  for (const row of rows) {
    if (row.kind !== "conflict" || (path !== undefined && path !== row.path)) continue;
    const action = resolve(row, side);
    if (action) next.set(row.path, action);
  }
  return next;
}

/**
 * Keep only eligible rows for one direction. A missing choice uses the default
 * action from the current comparison.
 * @param {readonly SyncRow[]} rows
 * @param {SyncDirection | string} direction
 * @param {SyncChoices} [choices]
 * @returns {SyncRow[]}
 */
export function select(rows, direction, choices) {
  const picked = choiceMap(choices);
  const selected = [];
  for (const row of rows) {
    const action = picked.has(row.path) ? picked.get(row.path) : row.action;
    if (inDirection(direction, action) && canSelect(row, action)) selected.push({ ...row, action });
  }
  return selected;
}

/** @type {(...args: Parameters<typeof select>) => {rows: SyncRow[], deletions: string[]}} */
export function selection(...args) {
  const rows = select(...args);
  return { rows, deletions: rows.filter(({ action }) => isDeletion(action)).map(({ path }) => path) };
}
