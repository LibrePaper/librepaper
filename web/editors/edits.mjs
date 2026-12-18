import { createMirror } from "./mirror.mjs";

const encoder = new TextEncoder();
const bytes = (text) => encoder.encode(text).byteLength;

// Loro's text API addresses JavaScript strings (UTF-16 code units), while the
// bridge contract deliberately speaks UTF-8 byte offsets.  Keep the conversion
// at this boundary; all operation history below is byte based as well.
function byteToUnits(text, wanted, right = false) {
  const target = Math.max(0, Math.min(bytes(text), Number(wanted) || 0));
  let atBytes = 0;
  let atUnits = 0;
  for (const character of text) {
    const width = bytes(character);
    if (target < atBytes + width || (target === atBytes + width && right)) {
      return right && target > atBytes ? atUnits + character.length : atUnits;
    }
    atBytes += width;
    atUnits += character.length;
    if (atBytes === target) return atUnits;
  }
  return text.length;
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
export function createEdits({ session, notify = () => {}, root, request, slug = "" }) {
  if (!session) throw new Error("editor session is required");
  const states = new Map();
  const watched = new Set();
  const mirror = root ? createMirror({ root, notify }) : null;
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
        undo: [],
        redo: [],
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
    state.pending = pending && pending.expected === current ? null : null;
    const operation = {
      start: patch.start,
      deletedBytes: bytes(patch.deleted),
      insertedBytes: bytes(patch.inserted),
      deleted: patch.deleted,
      inserted: patch.inserted,
      fromRev: state.rev,
      local: Boolean(pending && pending.expected === current),
    };
    state.rev += 1;
    operation.toRev = state.rev;
    state.operations.push(operation);
    state.text = current;
    state.snapshots.set(state.rev, current);
    if (operation.local && pending.role === "edit") {
      state.undo.push(operation);
      state.redo.length = 0;
    }
    announce(id, state);
    return true;
  }

  function transformRange(state, revision, start, end) {
    let from = start;
    let to = end;
    for (const operation of state.operations) {
      if (operation.fromRev < revision) continue;
      from = moveOffset(from, operation, "left");
      to = moveOffset(to, operation, "right");
    }
    return [from, Math.max(from, to)];
  }

  function currentEntry(id) {
    const file = entry(id);
    if (!file) throw new Error(`file not found: ${id}`);
    return file;
  }

  function applyAtUnits(id, start, end, inserted, role) {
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
    state.pending = { expected, operation, role };
    if (end > start) text.delete(start, end - start);
    if (inserted) text.insert(start, inserted);
    session.doc.commit();
    recordCurrent(id, state, state.pending);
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
    return applyAtUnits(id, from, Math.max(from, to), inserted, "edit");
  }

  function locate(operation, state) {
    const start = operation.start;
    const end = start + operation.insertedBytes;
    return transformRange(state, operation.toRev, start, end);
  }

  async function undo(params = {}) {
    const id = String(params.file || "");
    currentEntry(id);
    const state = stateFor(id);
    watched.add(id);
    const original = state.undo.pop();
    if (!original) return snapshot(id, state);
    const [startByte, endByte] = locate(original, state);
    const current = state.text;
    let from = byteToUnits(current, startByte, false);
    let to = byteToUnits(current, endByte, true);
    const segment = current.slice(from, to);
    // Delete precisely our insertion where possible.  If a peer edited inside
    // it, keep that peer's text and restore only the deleted local material.
    if (original.inserted && segment !== original.inserted) {
      const found = segment.indexOf(original.inserted);
      if (found >= 0) {
        from += found;
        to = from + original.inserted.length;
      } else {
        to = from;
      }
    }
    const result = applyAtUnits(id, from, to, original.deleted, "undo");
    const inverse = state.operations[state.operations.length - 1];
    state.redo.push({ original, inverse });
    return result;
  }

  async function redo(params = {}) {
    const id = String(params.file || "");
    currentEntry(id);
    const state = stateFor(id);
    watched.add(id);
    const item = state.redo.pop();
    if (!item) return snapshot(id, state);
    const [startByte, endByte] = locate(item.inverse, state);
    const current = state.text;
    let from = byteToUnits(current, startByte, false);
    let to = byteToUnits(current, endByte, true);
    const segment = current.slice(from, to);
    if (item.original.deleted && segment !== item.original.deleted) {
      const found = segment.indexOf(item.original.deleted);
      if (found >= 0) {
        from += found;
        to = from + item.original.deleted.length;
      } else {
        to = from;
      }
    }
    return applyAtUnits(id, from, to, item.original.inserted, "redo");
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
      notify("filesChanged", {});
      if (mirror) mirror.sync(session.list().map((file) => file.kind === "text"
        ? { ...file, text: textFor(file.id).toString() }
        : file), fetchAsset);
    }
  });

  return {
    files() {
      return session.list().map(({ id, path, kind }) => ({ id, path, kind }));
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
    refresh,
    close() {
      closed = true;
      unsubscribe?.();
      return mirror?.flush();
    },
    message() {},
  };
}
