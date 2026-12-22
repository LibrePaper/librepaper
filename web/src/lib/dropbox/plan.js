/**
 * Compare a project tree with its Dropbox copy and their last shared hashes.
 * The planner only describes choices; callers perform the selected action.
 */
export function plan(project = [], remote = [], base = {}) {
  const localByPath = index(project);
  const remoteByPath = index(remote);
  const paths = new Set([...localByPath.keys(), ...remoteByPath.keys(), ...Object.keys(base)]);
  const blocked = new Set();
  const rows = [];

  // Dropbox paths are case-insensitive on common clients. Treat distinct
  // spellings as ambiguous even when they came from opposite trees.
  const spellings = new Map();
  for (const path of paths) {
    const key = path.toLowerCase();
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

/** Resolve an unresolved row by choosing the local or Dropbox version. */
export function resolve(row, side) {
  if (!row || row.kind === "blocked") return null;
  if (side === "skip") return "skip";
  if (side === "local") return row.local ? "export" : "deleteRemote";
  if (side === "remote") return row.remote ? "import" : "deleteLocal";
  throw new TypeError("side must be 'local', 'remote', or 'skip'");
}

function index(entries) {
  const result = new Map();
  for (const entry of entries) result.set(entry.path, entry);
  return result;
}
