import { canSelect, choiceMap, choose, inDirection, isDeletion, plan as compare, select } from "./plan.js";

export { choose, resolve, select, selection } from "./plan.js";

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
const OPERATION_PREFIX = "sync:";
const DEFAULT_ACTIONS = new Map([
  ["import", "import"], ["export", "export"], ["deletedLocal", "deleteRemote"],
  ["deletedRemote", "deleteLocal"], ["conflict", "skip"],
]);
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

/** @param {SyncSnapshot} snapshot @returns {SyncReview} */
function normalize(snapshot) {
  if (typeof snapshot?.revision !== "string" || !snapshot.revision) {
    throw new SyncError("stale", "The sync comparison has no revision");
  }
  const {
    project, target, base, ignored, caseInsensitive, rows: reviewedRows, nativeRows, nativeAlternatives, ...metadata
  } = snapshot;
  const ignoredPaths = typeof ignored === "function" ? null : new Set(ignored);
  const isIgnored = typeof ignored === "function" ? ignored : (path) => ignoredPaths.has(path);
  const visibleTarget = target?.filter(({ path }) => !isIgnored(path));
  const visibleBase = Object.fromEntries(Object.entries(base ?? {}).filter(([path]) => !isIgnored(path)));
  const unavailable = snapshot.unavailable || (!reviewedRows && !snapshot.native && (!project || !target));
  const candidates = reviewedRows ?? (unavailable ? [] : compare(
    project?.filter(({ path }) => !isIgnored(path)), visibleTarget, visibleBase, { caseInsensitive },
  ));
  const noUsableTargetFiles = visibleTarget?.length === 0
    || (visibleTarget && !reviewedRows && !unavailable
      && !candidates.some((row) => row.remote && row.kind !== "blocked"));
  const emptyTarget = snapshot.emptyTarget ?? (!!noUsableTargetFiles && Object.keys(visibleBase).length > 0);

  /** @param {readonly SyncRow[]} entries */
  function normalizeRows(entries) {
    const paths = new Set();
    return entries.filter(({ path, ignored: skip }) => !skip && !isIgnored(path)).map((row) => {
      if (typeof row.path !== "string" || !row.path || paths.has(row.path)) {
        throw new SyncError("selection", "The sync comparison has an invalid or duplicate path");
      }
      paths.add(row.path);
      const empty = row.emptyTarget === true
        || (emptyTarget && !row.remote && (row.kind === "conflict" || row.kind === "deletedRemote"));
      if (row.kind === "blocked") return { ...row, action: null, emptyTarget: empty };
      if (row.kind === "same") return { ...row, action: "skip", emptyTarget: empty };
      if (empty) return { ...row, kind: "conflict", action: "skip", emptyTarget: true };
      return { ...row, action: row.action ?? DEFAULT_ACTIONS.get(row.kind) ?? null, emptyTarget: false };
    });
  }

  /** @param {SyncSnapshot["nativeRows"]} directions */
  function normalizeDirections(directions) {
    return Object.fromEntries(Object.entries(directions).map(([direction, rows]) => [direction, normalizeRows(rows)]));
  }

  return immutable({
    ...metadata,
    emptyTarget,
    unavailable,
    rows: normalizeRows(candidates),
    ...(nativeRows ? { nativeRows: normalizeDirections(nativeRows) } : {}),
    ...(nativeAlternatives ? {
      nativeAlternatives: Object.fromEntries(Object.entries(nativeAlternatives)
        .map(([key, directions]) => [key, normalizeDirections(directions)])),
    } : {}),
  });
}

/**
 * A review revision can pin the entire comparison. Adapters with per-file
 * evidence can also carry a choice across changes elsewhere in the comparison.
 * @param {SyncReview} snapshot
 * @param {SyncRow} row
 */
function conflictVersion(snapshot, row) {
  if (snapshot.native || snapshot.unavailable || row.kind !== "conflict" || !row.local || !row.remote) return null;
  const { local, remote } = row;
  if (Object.hasOwn(snapshot, "ignoreRevision") &&
      typeof local === "object" && local.hash &&
      typeof remote === "object" && remote.hash && remote.rev) {
    return JSON.stringify(["files", snapshot.ignoreRevision, local.hash, local.serverHash,
      remote.hash, remote.rawHash, remote.id, remote.rev]);
  }
  return JSON.stringify(["review", snapshot.revision]);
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
  /** @type {SyncReview | null} */
  let current = null;
  /** @type {Map<string, string | null>} */
  let choices = new Map();
  /** @type {Map<string, string>} */
  let versions = new Map();
  let generation = 0;
  let changing = false;
  /** @type {AbortController | null} */
  let active = null;
  /** @type {WeakSet<SyncPlan>} */
  const issued = new WeakSet();
  /** @type {Map<string, SyncPlan>} */
  const failures = new Map();

  function capabilities() {
    return {
      connect: typeof adapter.connect === "function",
      disconnect: typeof adapter.disconnect === "function",
      read: typeof adapter.read === "function",
      history: typeof adapter.history === "function",
      ignore: typeof adapter.readIgnore === "function" && typeof adapter.saveIgnore === "function",
      retry: typeof adapter.retry === "function",
      cancel: true,
      pull: true,
      push: true,
      recover: false,
      ...adapter.capabilities?.(),
    };
  }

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
    /** @type {Map<string, string | null>} */
    const retained = new Map();
    /** @type {Map<string, string>} */
    const freshVersions = new Map();
    for (const row of current.rows) {
      const version = conflictVersion(current, row);
      if (!version) continue;
      freshVersions.set(row.path, version);
      const action = choices.get(row.path);
      if (version === versions.get(row.path) && (action === "import" || action === "export") && canSelect(row, action)) {
        retained.set(row.path, action);
      }
    }
    versions = freshVersions;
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
    return snapshot && snapshot === current ? new Map(choices) : new Map();
  }

  /** @param {SyncReview | null} snapshot @param {string} side @param {string} [path] */
  function chooseConflict(snapshot, side, path) {
    if (!snapshot || snapshot !== current || now() >= snapshot.expiresAt || snapshot.unavailable) {
      return new Map();
    }
    choices = choose(snapshot.rows.filter((row) => row.kind === "conflict"), choices, side, path);
    return new Map(choices);
  }

  /** @param {string} path @param {string} [revision] @param {...any} args */
  async function read(path, revision = current?.revision, ...args) {
    requireCapability(capabilities().read);
    const snapshot = requireCurrent(current);
    if (revision !== snapshot.revision) throw stale();
    if (!snapshot.native && !snapshot.rows.some((row) => row.path === path)) throw stale();
    try {
      const result = await adapter.read(path, revision, ...args);
      requireCurrent(snapshot);
      return result;
    } catch (error) {
      requireCurrent(snapshot);
      throw error;
    }
  }

  /** @param {SyncDirection | string} direction @param {SyncPlanOptions} options */
  function plan(direction, { rows, reviewedDeletions = [], message = "", ...options } = {}) {
    ready();
    const snapshot = requireCurrent(current);
    if (direction !== "toProject" && direction !== "toTarget") {
      throw new SyncError("selection", "Choose a sync direction");
    }
    requireCapability(direction === "toProject" ? capabilities().pull : capabilities().push);
    let nativeRows = snapshot.native && snapshot.nativeRows?.[direction];
    if (options.nativeAlternative !== undefined) {
      const alternatives = snapshot.nativeAlternatives ?? {};
      const key = options.nativeAlternative;
      if (!snapshot.native || !Object.hasOwn(alternatives, key) || !alternatives[key][direction]) {
        throw new SyncError("selection", "Choose a reviewed sync operation");
      }
      nativeRows = alternatives[key][direction];
    }
    const allRows = nativeRows
      ? nativeRows.filter((row) => canSelect(row, row.action) && row.action !== "skip")
      : select(snapshot.rows, direction);
    let selected = allRows;

    if (rows !== undefined) {
      const approved = choiceMap(rows);
      if (Array.isArray(rows) && rows.length !== approved.size) {
        throw new SyncError("selection", "A sync path was selected more than once");
      }
      const known = new Map((nativeRows || snapshot.rows).map((row) => [row.path, row]));
      selected = [];
      for (const [path, action] of approved) {
        const row = known.get(path);
        if (!canSelect(row, action) || (action !== "skip" && !nativeRows && !inDirection(direction, action))) {
          throw new SyncError("selection", `Invalid sync action for ${path}`);
        }
        if (action !== "skip") selected.push({ ...row, action });
      }
      if (snapshot.native && (selected.length !== allRows.length
          || allRows.some((row) => approved.get(row.path) !== row.action))) {
        throw new SyncError("selection", "This sync target requires the full reviewed operation");
      }
    }

    if (!selected.length && !snapshot.native) {
      throw new SyncError("selection", "Choose files to sync");
    }
    const removed = selected.filter((row) => isDeletion(row.action)).map((row) => row.path);
    const nativeDeletions = snapshot.native && options.nativeAlternative === undefined
      ? snapshot.nativeDeletions?.[direction] : undefined;
    if (nativeRows && nativeDeletions) confirmDeletions(removed, nativeDeletions);
    if (snapshot.emptyTarget && direction === "toProject" && (nativeDeletions?.length || selected.some((row) => row.action === "deleteLocal"))) {
      throw new SyncError("unavailable", "Review the empty sync target before deleting project files");
    }
    const deletions = confirmDeletions(nativeDeletions ?? removed, reviewedDeletions);
    if (removed.some((path) => !deletions.includes(path))) {
      throw new SyncError("deletions", "The selected deletion paths do not match the provider review");
    }
    /** @type {SyncPlan} */
    const prepared = Object.freeze({
      operationId: OPERATION_PREFIX + ++nextOperation,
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
    if (prepared && !prepared.snapshot.native) {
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
      failures.delete(operationId);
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
      if (prepared && capabilities().retry) failures.set(operationId, prepared);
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
    return run(prepared.operationId, prepared, false, options);
  }

  /** @param {string} operationId @param {SyncOperationOptions} [options] */
  async function retry(operationId, options) {
    ready();
    const { retry, recover } = capabilities();
    requireCapability(retry);
    const failed = failures.get(operationId);
    if (failed) {
      if (now() >= failed.snapshot.expiresAt) {
        failures.delete(operationId);
        throw stale();
      }
    } else if (!recover || typeof operationId !== "string" || !operationId || operationId.startsWith(OPERATION_PREFIX)) {
      throw stale();
    }
    return run(operationId, failed, true, options);
  }

  function cancel() {
    if (!active || active.signal.aborted || !capabilities().cancel) return false;
    active.abort();
    return true;
  }

  async function change(available, action) {
    requireCapability(available);
    ready();
    changing = true;
    invalidate();
    failures.clear();
    choices.clear();
    versions.clear();
    try { return await action(); }
    finally { changing = false; }
  }

  return {
    capabilities, refresh, review, invalidate, conflictChoices, chooseConflict, read, plan, apply, retry, cancel,
    status: (...args) => adapter.status?.(...args),
    connect: (...args) => change(capabilities().connect, () => adapter.connect(...args)),
    disconnect: (...args) => change(capabilities().disconnect, () => adapter.disconnect(...args)),
    history: (...args) => capabilities().history ? adapter.history(...args) : [],
    readIgnore: (...args) => {
      requireCapability(capabilities().ignore);
      return adapter.readIgnore(...args);
    },
    saveIgnore: (text, revision, ...args) => change(capabilities().ignore, () => adapter.saveIgnore(text, revision, ...args)),
  };
}
