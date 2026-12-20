import { createMirror } from "./mirror.mjs";
import { createDocumentSession } from "../src/lib/document-session.js";
import { checkPlacement } from "../src/lib/file-manager.js";
import { toLf } from "../src/lib/line-endings.js";
import { normalisePath } from "../src/lib/paths.js";

const bytes = (text) => Buffer.byteLength(text, "utf8");
const MAX_SNAPSHOTS = 256;

// Loro's text API addresses JavaScript strings (UTF-16 code units), while the
// bridge contract deliberately speaks UTF-8 byte offsets.  Keep the conversion
// at this boundary; all operation history below is byte based as well.
function byteToUnits(text, wanted, right = false) {
  const body = Buffer.from(text, "utf8");
  let target = Math.max(0, Math.min(body.length, Number(wanted) || 0));
  const continuation = (value) => (value & 0xc0) === 0x80;
  if (target > 0 && target < body.length && continuation(body[target])) {
    if (right) while (target < body.length && continuation(body[target])) target++;
    else while (target > 0 && continuation(body[target])) target--;
  }
  return body.subarray(0, target).toString("utf8").length;
}

function unitsToByte(text, units) {
  return bytes(text.slice(0, Math.max(0, Math.min(text.length, units))));
}

function replacement(before, after) {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
  // Never make a patch boundary between the two UTF-16 code units of an
  // astral character.  Loro uses the same code-unit indexing as JavaScript.
  if (prefix > 0 && prefix < before.length && prefix < after.length
    && /[\uDC00-\uDFFF]/.test(before[prefix]) && /[\uD800-\uDBFF]/.test(before[prefix - 1])) prefix--;
  while (suffix > 0 && before.length - suffix > 0 && after.length - suffix > 0
    && /[\uDC00-\uDFFF]/.test(before[before.length - suffix])
    && /[\uD800-\uDBFF]/.test(before[before.length - suffix - 1])) suffix--;
  const oldEnd = before.length - suffix;
  const newEnd = after.length - suffix;
  return {
    start: unitsToByte(before, prefix),
    deleted: before.slice(prefix, oldEnd),
    inserted: after.slice(prefix, newEnd),
  };
}

function moveOffset(position, operation, association) {
  const start = operation.start;
  const end = start + operation.deletedBytes;
  const delta = operation.insertedBytes - operation.deletedBytes;
  if (position < start) return position;
  if (position > end) return position + delta;
  if (position === start && position === end) {
    return association === "left" ? start : start + operation.insertedBytes;
  }
  if (position === start) return association === "left" ? start : start + operation.insertedBytes;
  if (position === end) return start + operation.insertedBytes;
  return association === "left" ? start : start + operation.insertedBytes;
}

function asInteger(value, name) {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

/** @param {{session: any, notify?: (method: string, params: object) => void, root: string, request?: (path: string, init?: RequestInit) => Promise<Response>, slug?: string, rules?: object}} options */
export function createEdits({ session, notify = () => {}, root, request, slug = "", rules = {} }) {
  if (!session) throw new Error("editor session is required");
  const states = new Map();
  const watched = new Set();
  const mirror = root ? createMirror({ root, notify }) : null;
  const documentSession = createDocumentSession(session.doc, {
    anchors: session.anchors,
    anchorMemory: session.anchorMemory,
    history: { mergeInterval: 0 },
  });
  const { history } = documentSession;
  let closed = false;
  let closeResult;

  function textEntry(id) {
    const path = session.pathOf(id);
    return path ? { id, path, kind: "text" } : null;
  }

  function requireTextEntry(id) {
    if (!session.pathOf(id)) throw new Error(`file not found: ${id}`);
  }

  const textFor = (id) => {
    const text = session.textOf(id);
    if (!text) throw new Error(`text file not found: ${id}`);
    return text;
  };

  function stateFor(id) {
    let state = states.get(id);
    if (!state) {
      const binding = textFor(id);
      const text = binding.toString();
      state = {
        containerId: binding.id,
        firstBindingRev: 0,
        rev: 0,
        text,
        snapshots: new Map([[0, text]]),
        operations: [],
        pending: null,
      };
      states.set(id, state);
    }
    return state;
  }

  function snapshot(id, state = stateFor(id)) {
    return { file: id, text: state.text, rev: state.rev };
  }

  function announce(id, state) {
    if (watched.has(id)) notify("changed", snapshot(id, state));
  }

  function recordCurrent(id, state, file) {
    const text = textFor(id);
    const current = text.toString();
    if (text.id !== state.containerId) {
      state.containerId = text.id;
      state.pending = null;
      state.rev += 1;
      state.firstBindingRev = state.rev;
      state.text = current;
      state.snapshots = new Map([[state.rev, current]]);
      state.operations = [];
      announce(id, state);
      return true;
    }
    if (current === state.text) return false;
    const before = state.text;
    const pending = state.pending;
    const patch = pending && pending.file.path === file.path && pending.file.containerId === text.id
      && pending.expected === current
      ? pending.operation
      : replacement(before, current);
    state.pending = null;
    const operation = {
      start: patch.start,
      deletedBytes: bytes(patch.deleted),
      insertedBytes: bytes(patch.inserted),
      deleted: patch.deleted,
      inserted: patch.inserted,
      fromRev: state.rev,
    };
    state.rev += 1;
    operation.toRev = state.rev;
    state.operations.push(operation);
    state.text = current;
    state.snapshots.set(state.rev, current);
    const oldest = Math.max(0, state.rev - MAX_SNAPSHOTS + 1);
    for (const revision of state.snapshots.keys()) if (revision < oldest) state.snapshots.delete(revision);
    while (state.operations.length && state.operations[0].toRev < oldest) state.operations.shift();
    announce(id, state);
    return true;
  }

  function transformRange(state, revision, start, end) {
    let from = start;
    let to = end;
    for (const operation of state.operations) {
      if (operation.fromRev < revision) continue;
      const opStart = operation.start;
      const opEnd = opStart + operation.deletedBytes;
      const point = from === to;
      const overlaps = operation.deletedBytes > 0
        ? (point ? from > opStart && from < opEnd : from < opEnd && to > opStart)
        : (from < opStart && opStart < to);
      if (overlaps) throw new Error("stale edit overlaps a concurrent change");
      // A point edit must move right over a peer insertion at the same byte;
      // otherwise the insertion is immediately deleted by the stale replace.
      // A range uses right at its start and left at its end, preserving peer
      // insertions exactly on either boundary.
      from = moveOffset(from, operation, "right");
      to = moveOffset(to, operation, point ? "right" : "left");
    }
    return [from, Math.max(from, to)];
  }

  const listed = (files = session.list()) => files.map(({ id, path, kind }) => ({ id, path, kind }));

  async function file(params = {}) {
    const action = String(params.action || "");
    const id = String(params.file || "");
    const path = normalisePath(String(params.path || ""));
    if (action !== "delete" && !path) throw new Error("file path is required");
    let result = null;
    if (action === "add") {
      const placed = checkPlacement(rules, { kind: "text", path }, session.list(), session.folders());
      result = session.addText(placed);
    } else {
      const source = session.list().find(file => file.id === id);
      if (!source) throw new Error(`file not found: ${id}`);
      if (source.kind !== "text") throw new Error("editor file operations support text files only");
      if (action === "rename" || action === "move") {
        session.relocate([source], path, rules, true);
        result = id;
      } else if (action === "duplicate") {
        result = session.duplicateEntry(source, path, rules);
      } else if (action === "delete") {
        const main = session.meta?.get?.("main");
        if (main === id || main === source.path) throw new Error("cannot delete the main source file");
        session.removeFile(id);
      } else {
        throw new Error(`unknown file action: ${action}`);
      }
    }
    const files = listed();
    const resulting = result ? files.find((entry) => entry.id === result) || null : null;
    await mirror?.flush();
    return { files, file: resulting };
  }

  function syncFileState(id, state) {
    const file = textEntry(id);
    if (file && recordCurrent(id, state, file)) mirror?.update({ ...file, text: state.text });
  }

  const { readSnapshot: liveSnapshot, transactRpc } = documentSession.forTarget((id) => {
    const path = session.pathOf(id);
    const state = states.get(id);
    if (!path || !state) return null;
    return { path, revision: state.rev, containerId: state.containerId, source: state.text };
  });

  async function edit(params = {}) {
    const id = String(params.file || "");
    requireTextEntry(id);
    const state = stateFor(id);
    watched.add(id);
    syncFileState(id, state);
    const live = liveSnapshot(id);
    if (!live) throw new Error("editor file changed before edit");
    const revision = asInteger(params.rev, "rev");
    if (revision > state.rev) throw new Error("revision is ahead of the current file");
    if (revision < state.firstBindingRev) throw new Error("file binding changed. Copy your draft before reopening the file.");
    const base = state.snapshots.get(revision);
    if (base === undefined) throw new Error("revision is no longer available");
    const start = asInteger(params.start, "start");
    const end = asInteger(params.end, "end");
    if (end < start || end > bytes(base)) throw new Error("edit range is outside the file");
    const [fromByte, toByte] = transformRange(state, revision, start, end);
    const current = state.text;
    const from = byteToUnits(current, fromByte, false);
    const to = byteToUnits(current, toByte, true);
    const endUnit = Math.max(from, to);
    const raw = String(params.text ?? "");
    // A minimal byte diff can leave the LF of a CRLF in the unchanged suffix.
    const inserted = toLf(raw.endsWith("\r") && current[endUnit] === "\n" ? raw.slice(0, -1) : raw);
    if (/[\ud800-\udfff]/u.test(inserted)) throw new Error("edit text must be valid Unicode");
    const deleted = current.slice(from, endUnit);
    const expected = current.slice(0, from) + inserted + current.slice(endUnit);
    const plan = {
      file: live.file,
      baseRevision: live.revision,
      baseSource: live.source,
      source: expected,
      changes: [{ from, to: endUnit, insert: inserted, expected: deleted }],
    };

    state.pending = {
      file: live.file,
      expected,
      operation: { start: unitsToByte(current, from), deleted, inserted },
    };
    let result;
    try {
      result = transactRpc(plan, {});
    } finally {
      // onFiles records the text commit before acknowledgment. Also reconcile
      // on a rejected or throwing write while its exact span is still known.
      try { syncFileState(id, state); }
      finally { state.pending = null; }
    }
    if (!result.accepted && (!result.committed || !liveSnapshot(id))) {
      await mirror?.flush();
      throw new Error(`editor edit rejected: ${result.reason}`);
    }
    await mirror?.flush();
    return snapshot(id, state);
  }

  async function changeHistory(params, action) {
    const id = String(params.file || "");
    requireTextEntry(id);
    const state = stateFor(id);
    watched.add(id);
    syncFileState(id, state);
    if (!history[action]()) return snapshot(id, state);
    // Let review-anchor repair finish before acknowledging the RPC.
    await Promise.resolve();
    syncFileState(id, state);
    await mirror?.flush();
    return snapshot(id, state);
  }

  async function fetchAsset(sha) {
    if (!request) throw new Error("asset request is unavailable");
    const response = await request(`/api/documents/${encodeURIComponent(slug)}/assets/${encodeURIComponent(sha)}`);
    if (!response.ok) throw new Error(`asset request failed (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  }

  async function refresh() {
    if (closed) return;
    const files = session.list();
    for (const file of files) if (file.kind === "text") stateFor(file.id);
    if (mirror) {
      await mirror.sync(files.map((file) => file.kind === "text"
        ? { ...file, text: textFor(file.id).toString() }
        : file), fetchAsset);
    }
  }

  const unsubscribe = session.onFiles((events) => {
    if (closed) return;
    const changed = new Set();
    let directoryChanged = false;
    for (const event of events || []) {
      const path = event?.path;
      if (Array.isArray(path) && path[0] === "files" && typeof path[1] === "string") changed.add(path[1]);
      else directoryChanged = true;
    }
    for (const id of changed) {
      const file = textEntry(id);
      if (!file) continue;
      const state = stateFor(id);
      recordCurrent(id, state, file);
      if (mirror) mirror.update({ ...file, text: textFor(id).toString() });
    }
    if (directoryChanged) {
      const files = session.list();
      notify("files", { files: listed(files) });
      if (mirror) mirror.sync(files.map((file) => file.kind === "text"
        ? { ...file, text: textFor(file.id).toString() }
        : file), fetchAsset);
    }
  });

  return {
    files() {
      return listed();
    },
    async read(params = {}) {
      const id = String(params.file || "");
      requireTextEntry(id);
      watched.add(id);
      const state = stateFor(id);
      syncFileState(id, state);
      return snapshot(id, state);
    },
    edit,
    undo: (params = {}) => changeHistory(params, "undo"),
    redo: (params = {}) => changeHistory(params, "redo"),
    file,
    refresh,
    close() {
      if (closed) return closeResult;
      closed = true;
      unsubscribe?.();
      documentSession.destroy();
      closeResult = mirror?.flush();
      return closeResult;
    },
    message() {},
  };
}
