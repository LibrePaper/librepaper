import { createMirror } from "./mirror.mjs";
import { UndoManager } from "loro-crdt";
import { checkPlacement } from "../src/lib/file-manager.js";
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

/** @param {{session: any, notify?: (method: string, params: object) => void, root: string, request?: (path: string, init?: RequestInit) => Promise<Response>, slug?: string}} options */
export function createEdits({ session, notify = () => {}, root, request, slug = "", rules = {} }) {
  if (!session) throw new Error("editor session is required");
  const states = new Map();
  const watched = new Set();
  const mirror = root ? createMirror({ root, notify }) : null;
  // One manager per document is intentional: this is the same local-only
  // manager used by the browser editor.  Directory transactions are excluded,
  // and a zero merge interval makes each bridge RPC an undo step.
  const undoManager = new UndoManager(session.doc, { excludeOriginPrefixes: ["directory"] });
  undoManager.setMergeInterval(0);
  let closed = false;

  const entry = (id) => session.list().find((file) => file.id === id) || null;
  const textFor = (id) => {
    const text = session.textOf(id);
    if (!text) throw new Error(`text file not found: ${id}`);
    return text;
  };

  function stateFor(id) {
    let state = states.get(id);
    if (!state) {
      const text = textFor(id).toString();
      state = {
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

  function recordCurrent(id, state, pending = null) {
    const current = textFor(id).toString();
    if (current === state.text) return false;
    const before = state.text;
    const patch = pending && pending.expected === current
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

  function currentEntry(id) {
    const file = entry(id);
    if (!file) throw new Error(`file not found: ${id}`);
    return file;
  }

  const listed = () => session.list().map(({ id, path, kind }) => ({ id, path, kind }));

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
      const source = currentEntry(id);
      if (source.kind !== "text") throw new Error("editor file operations support text files only");
      if (action === "rename" || action === "move") {
        session.relocate([source], path, rules, true);
        result = id;
      } else if (action === "duplicate") {
        checkPlacement(rules, { ...source, path }, session.list(), session.folders());
        session.duplicateEntry(source, path, rules);
        result = session.list().find((entry) => entry.kind === "text" && entry.path === path)?.id || null;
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

  async function applyAtUnits(id, start, end, inserted) {
    const state = stateFor(id);
    const text = textFor(id);
    const before = state.text;
    const deleted = before.slice(start, end);
    const expected = `${before.slice(0, start)}${inserted}${before.slice(end)}`;
    const operation = {
      start: unitsToByte(before, start),
      deletedBytes: bytes(deleted),
      insertedBytes: bytes(inserted),
      deleted,
      inserted,
    };
    state.pending = { expected, operation };
    if (end > start) text.delete(start, end - start);
    if (inserted) text.insert(start, inserted);
    session.doc.commit();
    recordCurrent(id, state, state.pending);
    await mirror?.flush();
    return snapshot(id, state);
  }

  async function edit(params = {}) {
    const id = String(params.file || "");
    currentEntry(id);
    const state = stateFor(id);
    watched.add(id);
    const revision = asInteger(params.rev, "rev");
    if (revision > state.rev) throw new Error("revision is ahead of the current file");
    const base = state.snapshots.get(revision);
    if (base === undefined) throw new Error("revision is no longer available");
    const start = asInteger(params.start, "start");
    const end = asInteger(params.end, "end");
    if (end < start || end > bytes(base)) throw new Error("edit range is outside the file");
    const inserted = String(params.text ?? "");
    const [fromByte, toByte] = transformRange(state, revision, start, end);
    const current = state.text;
    const from = byteToUnits(current, fromByte, false);
    const to = byteToUnits(current, toByte, true);
    return applyAtUnits(id, from, Math.max(from, to), inserted);
  }

  async function undo(params = {}) {
    const id = String(params.file || "");
    currentEntry(id);
    const state = stateFor(id);
    watched.add(id);
    if (!undoManager.canUndo()) return snapshot(id, state);
    undoManager.undo();
    recordCurrent(id, state, state.pending);
    await mirror?.flush();
    return snapshot(id, state);
  }

  async function redo(params = {}) {
    const id = String(params.file || "");
    currentEntry(id);
    const state = stateFor(id);
    watched.add(id);
    if (!undoManager.canRedo()) return snapshot(id, state);
    undoManager.redo();
    recordCurrent(id, state, state.pending);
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
      const file = entry(id);
      if (!file || file.kind !== "text") continue;
      const state = stateFor(id);
      recordCurrent(id, state, state.pending);
      if (mirror) mirror.update({ ...file, text: textFor(id).toString() });
    }
    if (directoryChanged) {
      notify("files", { files: listed() });
      if (mirror) mirror.sync(session.list().map((file) => file.kind === "text"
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
      currentEntry(id);
      watched.add(id);
      const state = stateFor(id);
      recordCurrent(id, state, state.pending);
      return snapshot(id, state);
    },
    edit,
    undo,
    redo,
    file,
    refresh,
    close() {
      closed = true;
      unsubscribe?.();
      undoManager.free();
      return mirror?.flush();
    },
    message() {},
  };
}
