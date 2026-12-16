import { MapMode } from "@codemirror/state";

// Buffer native source updates while the browser owns an active IME
// composition. The editor can then rebase the completed composition once,
// instead of publishing each provisional syllable to the shared document.
export function createCompositionBuffer() {
  let current = null;
  return {
    get active() { return current !== null; },
    begin(source, state) {
      if (current) return;
      current = { source, state, latestSource: source, mappings: [] };
    },
    deferSource(source, changes) {
      if (!current) return false;
      current.latestSource = source;
      if (typeof changes?.mapPos === "function") current.mappings.push(changes);
      return true;
    },
    finish() {
      const result = current;
      current = null;
      return result;
    },
    cancel() {
      const result = current;
      current = null;
      return result;
    },
  };
}

export function rebaseCompositionChanges(changes, mappings, source, baseSource = source) {
  if (source !== baseSource && !mappings?.length) return null;
  const rebased = [];
  for (const change of changes || []) {
    const insertion = change.from === change.to;
    let from = change.from, to = change.to;
    for (const mapping of mappings || []) {
      from = mapping.mapPos(from, insertion ? 1 : -1, MapMode.TrackDel);
      to = mapping.mapPos(to, 1, MapMode.TrackDel);
      if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
    }
    if (from < 0 || to < from || to > source.length || source.slice(from, to) !== change.expected) return null;
    rebased.push({ ...change, from, to });
  }
  rebased.sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < rebased.length; i++) if (rebased[i].from < rebased[i - 1].to) return null;
  const result = [...rebased].sort((a, b) => b.from - a.from).reduce((text, change) =>
    text.slice(0, change.from) + change.insert + text.slice(change.to), source);
  return { changes: rebased, source: result };
}

const mapForward = (position, changes, assoc) => {
  let delta = 0;
  for (const change of changes || []) {
    const start = change.from + delta;
    const end = start + change.insert.length;
    if (position < start) break;
    if (position <= end) return assoc < 0 ? start : end;
    delta += change.insert.length - (change.to - change.from);
  }
  return position + delta;
};

const mapBackward = (position, changes, assoc) => {
  let delta = 0;
  for (const change of changes || []) {
    const start = change.from + delta;
    const end = start + change.insert.length;
    if (position < start) break;
    if (position <= end) return assoc < 0 ? change.from : change.to;
    delta += change.insert.length - (change.to - change.from);
  }
  return position - delta;
};

export function mapCompositionPosition(position, localChanges, remoteMappings, rebasedChanges, assoc = 1) {
  if (!Number.isInteger(position)) return null;
  let mapped = mapBackward(position, localChanges, assoc);
  for (const mapping of remoteMappings || []) {
    mapped = mapping.mapPos(mapped, assoc, MapMode.TrackDel);
    if (!Number.isInteger(mapped)) return null;
  }
  return mapForward(mapped, rebasedChanges, assoc);
}
