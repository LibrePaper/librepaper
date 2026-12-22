import { canSelect, choiceMap, choose, DEFAULT_ACTIONS, inDirection, isDeletion, select } from "./plan.js";

export { resolve, selection } from "./plan.js";

/** @typedef {import("./contract.js").SyncAdapter} SyncAdapter */
/** @typedef {import("./contract.js").SyncDirection} SyncDirection */
/** @typedef {import("./contract.js").SyncRow} SyncRow */
/** @typedef {import("./contract.js").SyncSnapshot} SyncSnapshot */
/** @typedef {import("./contract.js").SyncReview} SyncReview */
/** @typedef {import("./contract.js").SyncPlan} SyncPlan */
/** @typedef {import("./contract.js").SyncPlanOptions} SyncPlanOptions */
/** @typedef {import("./contract.js").SyncOperationOptions} SyncOperationOptions */
/** @typedef {import("./contract.js").SyncOperationContext} SyncOperationContext */
/** @typedef {import("./contract.js").SyncProgress} SyncProgress */

const REVIEW_TTL = 15 * 60 * 1000;
let nextOperation = 0;

/**
 * Errors raised before dispatch. Adapters retain their own failure details, such as
 * a rejected remote revision or a path that failed partway through an operation.
 */
export class SyncError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SyncError";
    this.code = code;
    this.stale = code === "stale";
  }
}

function stale() {
  return new SyncError("stale", "The sync review has changed or expired");
}

/**
 * Snapshot evidence and plan options are plain data. Detach them from both the
 * transport response and reactive inputs before showing or applying the review.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function immutable(value) {
  if (Array.isArray(value)) return /** @type {T} */ (Object.freeze(value.map(immutable)));
  if (value && typeof value === "object") {
    const entries = Object.entries(value).map(([key, item]) => [key, immutable(item)]);
    return /** @type {T} */ (Object.freeze(Object.fromEntries(entries)));
  }
  return value;
}

/**
 * Normalizing a review again gives the same review, so a caller can hand one it
 * already holds back to review().
 * @param {SyncSnapshot} snapshot
 * @returns {SyncReview}
 */
function normalize(snapshot) {
  if (typeof snapshot?.revision !== "string" || !snapshot.revision) {
    throw new SyncError("stale", "The sync comparison has no revision");
  }
  const { rows = [], transfers, emptyTarget = false, unavailable = false, ...details } = snapshot;

  /** @param {readonly SyncRow[]} entries @param {boolean} [emptied] @returns {SyncRow[]} */
  function normalizeRows(entries, emptied = false) {
    const paths = new Set();
    return entries.filter((row) => row.kind !== "same").map((row) => {
      if (!Object.hasOwn(DEFAULT_ACTIONS, row.kind)) throw new SyncError("selection", `Unknown sync kind for ${row.path}`);
      if (typeof row.path !== "string" || !row.path || paths.has(row.path)) {
        throw new SyncError("selection", "The sync comparison has an invalid or duplicate path");
      }
      paths.add(row.path);
      // An empty target proves nothing about what the other side deleted.
      if (emptied && !row.remote && (row.kind === "conflict" || row.kind === "deletedRemote")) {
        return { ...row, kind: "conflict", action: "skip", emptyTarget: true };
      }
      return { ...row, action: DEFAULT_ACTIONS[row.kind], emptyTarget: false };
    });
  }

  return immutable({
    ...details,
    emptyTarget: Boolean(emptyTarget),
    unavailable: Boolean(unavailable),
    rows: normalizeRows(rows, Boolean(emptyTarget)),
    // These rows move together, so a deletion among them stays one for plan() to refuse.
    ...(transfers ? {
      transfers: Object.fromEntries(Object.entries(transfers).map(([direction, list]) => [direction, normalizeRows(list)])),
    } : {}),
  });
}

/**
 * A choice holds while its evidence does: the row's own revision when the
 * adapter has per-file evidence, else the revision of the whole comparison.
 * @param {SyncReview} snapshot
 * @param {SyncRow} row
 */
function evidence(snapshot, row) {
  return row.choiceRevision ?? snapshot.revision;
}

/** @param {Iterable<string>} paths */
function uniquePaths(paths) {
  if (typeof paths === "string") throw new SyncError("deletions", "Review each deletion path");
  const list = [...paths];
  if (list.some((path) => typeof path !== "string" || !path) || new Set(list).size !== list.length) {
    throw new SyncError("deletions", "Review each deletion path once");
  }
  return list.sort();
}

/** @param {readonly string[]} required @param {Iterable<string>} confirmed */
function confirmDeletions(required, confirmed) {
  const expected = uniquePaths(required);
  const reviewed = uniquePaths(confirmed);
  if (expected.length !== reviewed.length || expected.some((path, index) => path !== reviewed[index])) {
    throw new SyncError("deletions", "The selected deletion paths require confirmation");
  }
  return expected;
}

/**
 * Owns a single provider connection's review and operations. The review and each
 * of its plans belong to this instance and are invalidated when it refreshes or
 * dispatches a mutation. Retry is a separate provider-validated operation.
 *
 * @param {SyncAdapter} adapter
 * @param {{now?: () => number, reviewTTL?: number}} [configuration]
 */
export function createSync(adapter, { now = Date.now, reviewTTL = REVIEW_TTL } = {}) {
  const capabilities = Object.freeze({
    connect: typeof adapter.connect === "function",
    disconnect: typeof adapter.disconnect === "function",
    read: typeof adapter.read === "function",
    history: typeof adapter.history === "function",
    ignore: typeof adapter.readIgnore === "function" && typeof adapter.saveIgnore === "function",
    retry: typeof adapter.retry === "function",
    recover: adapter.recover === true,
    cancel: adapter.cancel !== false,
  });
  /** @type {SyncReview | null} */
  let current = null;
  /** @type {Map<string, {action: import("./contract.js").SyncAction, evidence: string}>} */
  let choices = new Map();
  let generation = 0;
  let changing = false;
  /** @type {AbortController | null} */
  let active = null;
  /** @type {WeakSet<SyncPlan>} */
  const issued = new WeakSet();
  // Only the latest failed plan can be retried. A target that recovers on its
  // own needs no copy of the plan.
  /** @type {SyncPlan | null} */
  let failure = null;

  function invalidate() {
    current = null;
    generation++;
  }

  function ready() {
    if (active || changing) throw new SyncError("busy", "A sync operation is in progress");
  }

  function requireCapability(available) {
    if (!available) throw new SyncError("unsupported", "This sync target does not support the operation");
  }

  /** @param {SyncReview} review */
  function requireCurrent(review) {
    if (!review || current !== review || now() >= review.expiresAt) throw stale();
    if (review.unavailable) throw new SyncError("unavailable", "The sync target is unavailable");
    return review;
  }

  /** @param {SyncSnapshot} snapshot */
  function review(snapshot) {
    ready();
    invalidate();
    const fresh = normalize(snapshot);
    const expiresAt = Math.min(now() + reviewTTL, fresh.expiresAt ?? Infinity);
    current = Object.freeze({ ...fresh, expiresAt });
    // A deletion choice never survives, and an import or export only while the
    // same two files are still in conflict.
    /** @type {typeof choices} */
    const retained = new Map();
    for (const row of current.rows) {
      const choice = choices.get(row.path);
      if (choice && !current.unavailable && row.kind === "conflict" && row.local && row.remote
          && (choice.action === "import" || choice.action === "export")
          && choice.evidence === evidence(current, row)) {
        retained.set(row.path, choice);
      }
    }
    choices = retained;
    return current;
  }

  async function refresh(...args) {
    ready();
    invalidate();
    const request = generation;
    let result;
    try { result = await adapter.snapshot(...args); }
    catch (error) {
      if (request !== generation) throw stale();
      throw error;
    }
    if (request !== generation) throw stale();
    return review(result);
  }

  /** @param {SyncReview | null} snapshot */
  function conflictChoices(snapshot) {
    return snapshot && snapshot === current
      ? new Map([...choices].map(([path, { action }]) => [path, action]))
      : new Map();
  }

  /** @param {SyncReview | null} snapshot @param {string} side @param {string} [path] */
  function chooseConflict(snapshot, side, path) {
    if (!snapshot || snapshot !== current || now() >= snapshot.expiresAt || snapshot.unavailable) {
      return new Map();
    }
    const picked = choose(snapshot.rows, conflictChoices(snapshot), side, path);
    for (const row of snapshot.rows) {
      const action = picked.get(row.path);
      if (action) choices.set(row.path, { action, evidence: evidence(snapshot, row) });
    }
    return conflictChoices(snapshot);
  }

  /** @param {string} path @param {string} [revision] @param {...any} args */
  async function read(path, revision = current?.revision, ...args) {
    requireCapability(capabilities.read);
    const snapshot = requireCurrent(current);
    if (revision !== snapshot.revision || !snapshot.rows.some((row) => row.path === path)) throw stale();
    try {
      const result = await adapter.read(path, revision, ...args);
      requireCurrent(snapshot);
      return result;
    } catch (error) {
      requireCurrent(snapshot);
      throw error;
    }
  }

  /**
   * The rows a caller picked, each of which must be known, allowed, and move in
   * the direction asked for.
   * @param {SyncReview} snapshot
   * @param {SyncDirection} direction
   * @param {NonNullable<SyncPlanOptions["rows"]>} rows
   * @returns {SyncRow[]}
   */
  function chosenRows(snapshot, direction, rows) {
    const approved = choiceMap(rows);
    if (Array.isArray(rows) && rows.length !== approved.size) {
      throw new SyncError("selection", "A sync path was selected more than once");
    }
    const known = new Map(snapshot.rows.map((row) => [row.path, row]));
    const chosen = [];
    for (const [path, action] of approved) {
      const row = known.get(path);
      if (!canSelect(row, action) || (action !== "skip" && !inDirection(direction, action))) {
        throw new SyncError("selection", `Invalid sync action for ${path}`);
      }
      if (action !== "skip") chosen.push({ ...row, action });
    }
    return chosen;
  }

  /** @param {SyncDirection | string} direction @param {SyncPlanOptions} options */
  function plan(direction, { rows, reviewedDeletions = [], message = "", ...options } = {}) {
    ready();
    const snapshot = requireCurrent(current);
    if (direction !== "toProject" && direction !== "toTarget") {
      throw new SyncError("selection", "Choose a sync direction");
    }
    /** @type {readonly SyncRow[]} */
    let selected;
    if (snapshot.transfers) {
      if (rows !== undefined) throw new SyncError("selection", "This sync target cannot move part of the comparison");
      if (!snapshot.transfers[direction]) throw new SyncError("selection", "This sync target has nothing to move that way");
      selected = snapshot.transfers[direction];
    } else {
      selected = rows === undefined ? select(snapshot.rows, direction) : chosenRows(snapshot, direction, rows);
      if (!selected.length) throw new SyncError("selection", "Choose files to sync");
    }
    if (snapshot.emptyTarget && selected.some((row) => row.action === "deleteLocal")) {
      throw new SyncError("unavailable", "Review the empty sync target before deleting project files");
    }
    const deletions = confirmDeletions(
      selected.filter((row) => isDeletion(row.action)).map((row) => row.path), reviewedDeletions,
    );
    /** @type {SyncPlan} */
    const prepared = Object.freeze({
      operationId: `sync:${++nextOperation}`,
      revision: snapshot.revision,
      direction,
      message: message.trim(),
      rows: immutable(selected),
      deletions: Object.freeze(deletions),
      options: immutable(options),
      snapshot,
    });
    issued.add(prepared);
    return prepared;
  }

  /**
   * @param {string} operationId
   * @param {SyncPlan | undefined} prepared
   * @param {boolean} retrying
   * @param {SyncOperationOptions} options
   */
  async function run(operationId, prepared, retrying, { onProgress } = {}) {
    const controller = new AbortController();
    active = controller;
    invalidate();
    if (prepared && !prepared.snapshot.transfers) {
      for (const { path } of prepared.rows) choices.delete(path);
    } else {
      choices.clear();
    }
    /** @type {SyncProgress} */
    let progress = {
      operationId, completed: 0, total: prepared?.rows.length ?? 0,
      phase: retrying ? "retrying" : "applying",
    };
    /** @param {Partial<SyncProgress>} change */
    function report(change = {}) {
      progress = { ...progress, ...change };
      // A progress observer must not abort a write or make a successful write
      // appear failed and eligible for retry.
      try { onProgress?.({ ...progress }); } catch { /* observer error */ }
    }
    /** @type {SyncOperationContext} */
    const context = { signal: controller.signal, onProgress: ({ completed = progress.completed, total = progress.total, failedPath = null }) => {
      report({ completed, total, failedPath });
    }, plan: prepared };

    try {
      report();
      controller.signal.throwIfAborted();
      const output = await (retrying ? adapter.retry(operationId, context) : adapter.apply(prepared, context));
      failure = null;
      if (output?.stopped) {
        report({ phase: "stopped", failedPath: null });
        return output;
      }
      if (prepared) {
        try { await adapter.recordHistory?.(prepared); } catch { /* history is optional */ }
      }
      report({ phase: "complete", completed: progress.total, failedPath: null });
      return output;
    } catch (error) {
      if (prepared && capabilities.retry && !capabilities.recover) failure = prepared;
      report({
        phase: error?.name === "AbortError" ? "cancelled" : "failed",
        completed: error?.completed ?? progress.completed,
        failedPath: error?.failedPath ?? progress.failedPath,
      });
      throw error;
    } finally {
      active = null;
    }
  }

  /** @param {SyncPlan} prepared @param {SyncOperationOptions} [options] */
  async function apply(prepared, options) {
    ready();
    if (!issued.has(prepared)) throw stale();
    requireCurrent(prepared.snapshot);
    issued.delete(prepared);
    failure = null;
    return run(prepared.operationId, prepared, false, options);
  }

  /** @param {string} operationId @param {SyncOperationOptions} [options] */
  async function retry(operationId, options) {
    ready();
    requireCapability(capabilities.retry);
    if (capabilities.recover) {
      if (typeof operationId !== "string" || !operationId) throw stale();
      return run(operationId, undefined, true, options);
    }
    const failed = failure?.operationId === operationId ? failure : null;
    if (!failed || now() >= failed.snapshot.expiresAt) throw stale();
    return run(operationId, failed, true, options);
  }

  function cancel() {
    if (!active || active.signal.aborted || !capabilities.cancel) return false;
    active.abort();
    return true;
  }

  async function change(available, action) {
    requireCapability(available);
    ready();
    changing = true;
    invalidate();
    failure = null;
    choices.clear();
    try { return await action(); }
    finally { changing = false; }
  }

  return {
    capabilities, refresh, review, invalidate, conflictChoices, chooseConflict, read, plan, apply, retry, cancel,
    status: () => adapter.status?.(),
    connect: (...args) => change(capabilities.connect, () => adapter.connect(...args)),
    disconnect: (...args) => change(capabilities.disconnect, () => adapter.disconnect(...args)),
    history: (...args) => capabilities.history ? adapter.history(...args) : [],
    readIgnore: (...args) => {
      requireCapability(capabilities.ignore);
      return adapter.readIgnore(...args);
    },
    saveIgnore: (text, revision, ...args) => change(capabilities.ignore, () => adapter.saveIgnore(text, revision, ...args)),
  };
}
