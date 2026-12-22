/**
 * Compare a project and a target against their last shared hashes.
 * The planner only describes choices; callers perform the selected action.
 */
export function plan(project = [], remote = [], base = {}, { caseInsensitive = true } = {}) {
  const localByPath = index(project);
  const remoteByPath = index(remote);
  const livePaths = new Set([...localByPath.keys(), ...remoteByPath.keys()]);
  const paths = new Set([...livePaths, ...Object.keys(base)]);
  const blocked = new Set();
  const rows = [];

  // A target that folds case cannot distinguish these paths, even when
  // the spellings came from opposite trees. Baseline-only paths are absent
  // from both trees and cannot collide with a live path.
  const spellings = new Map();
  for (const path of livePaths) {
    const key = caseInsensitive ? path.normalize("NFC").toLowerCase() : path;
    if (!spellings.has(key)) spellings.set(key, new Set());
    spellings.get(key).add(path);
  }
  for (const variants of spellings.values()) {
    if (variants.size < 2) continue;
    for (const path of variants) {
      blocked.add(path);
      rows.push({ path, kind: "blocked", action: null, local: localByPath.get(path) ?? null, remote: remoteByPath.get(path) ?? null });
    }
  }

  for (const path of paths) {
    if (blocked.has(path)) continue;
    const local = localByPath.get(path) ?? null;
    const other = remoteByPath.get(path) ?? null;
    const record = base[path];
    const common = record && typeof record === "object" ? record.hash : record;
    let kind;
    let action;

    if (local?.blocked || other?.blocked) {
      kind = "blocked";
      action = null;
    } else if (local && other && local.hash === other.hash) {
      kind = "same";
      action = "skip";
    } else if (!Object.hasOwn(base, path)) {
      if (local && other) { kind = "conflict"; action = null; }
      else if (local) { kind = "export"; action = "export"; }
      else if (other) { kind = "import"; action = "import"; }
      else continue;
    } else if (!local && other) {
      if (other.hash === common) { kind = "deletedLocal"; action = null; }
      else { kind = "conflict"; action = null; }
    } else if (local && !other) {
      if (local.hash === common) { kind = "deletedRemote"; action = null; }
      else { kind = "conflict"; action = null; }
    } else if (!local && !other) {
      kind = "same";
      action = "skip";
    } else if (local.hash === common) {
      kind = "import";
      action = "import";
    } else if (other.hash === common) {
      kind = "export";
      action = "export";
    } else {
      kind = "conflict";
      action = null;
    }
    rows.push({ path, kind, action, local, remote: other });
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
  if (!row || row.kind === "blocked" || row.ignored) return null;
  if (side === "skip") return "skip";
  /** @type {SyncAction} */
  let action;
  if (side === "local") action = row.local ? "export" : "deleteRemote";
  else if (side === "remote") action = row.remote ? "import" : "deleteLocal";
  else throw new TypeError("side must be 'local', 'remote', or 'skip'");
  return allows(row, action) ? action : null;
}

function index(entries) {
  const result = new Map();
  for (const entry of entries) result.set(entry.path, entry);
  return result;
}


/** @param {SyncRow} row @param {string} action */
function allows(row, action) {
  if (row.allowedActions && !row.allowedActions.some((allowed) => allowed === action)) return false;
  switch (action) {
    case "import": return !!row.remote;
    case "export": return !!row.local;
    case "deleteLocal": return !!row.local && !row.remote && !row.emptyTarget;
    case "deleteRemote": return !!row.remote && !row.local;
    default: return false;
  }
}

/** @param {SyncRow} row */
export function isConflict(row) {
  return row.kind === "conflict" || row.kind === "deletedLocal" || row.kind === "deletedRemote";
}

export function isDeletion(action) {
  return action === "deleteLocal" || action === "deleteRemote";
}

/** @param {SyncRow} row @param {string} action */
export function canSelect(row, action) {
  if (!row || row.ignored || row.kind === "blocked" || row.kind === "same") return false;
  if (action === "skip") return true;
  return (row.action === action || isConflict(row)) && allows(row, action);
}

/** @param {SyncDirection | string} direction @param {string} action */
export function inDirection(direction, action) {
  if (direction === "toProject") return action === "import" || action === "deleteLocal";
  if (direction === "toTarget") return action === "export" || action === "deleteRemote";
  return false;
}

/** @param {SyncChoices} choices @returns {Map<string, string | null>} */
export function choiceMap(choices) {
  if (Array.isArray(choices)) {
    return new Map(choices.map(({ path, action }) => [path, action]));
  }
  return new Map(/** @type {ReadonlyMap<string, string | null>} */ (choices));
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
    if (path === undefined ? row.kind !== "conflict" : path !== row.path || !isConflict(row)) continue;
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
