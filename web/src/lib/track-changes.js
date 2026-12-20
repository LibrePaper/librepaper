// Tracked changes live in the shared document, in the `changes` root map. Each
// record is a map container, so two peers writing different keys of one record
// both keep their write. A change record is one author's edit of one region:
// the text it inserted (a span, between two Loro cursors, or none). A fragment
// record is one piece of deleted text, anchored by a cursor on the character
// after it and ordered among the fragments at its point by its rank. Gaps are
// not stored: the fragments that resolve to one offset form the gap there, in
// rank order. So a rejected change puts its text back where it was, whatever
// order the decisions come in.
//
// This module plans how an edit changes the records (pure, shared with the
// Rust port through the fixtures), writes the records, resolves them to
// offsets, decides them and keeps them in step with untracked edits
// (untrackedSplice). Records of the earlier model are read in place and
// rewritten as containers the first time something is written to them.
//
// Offsets are UTF-16 everywhere, the same as CodeMirror and loro-crdt in JS.

import { loroClasses } from "./loro-classes.js";
import { charWidth, cursorAt, cursorPos, fileText, lastCharStart } from "./loro-cursor.js";

export const CHANGES = "changes";

function firstGapOffsets(gaps) {
  const first = new Map();
  for (const g of gaps) for (const f of g.fragments) if (!first.has(f.change)) first.set(f.change, g.at);
  return first;
}

// The origin an idle prune commits under. Its writes tidy records nobody typed,
// so the editor's undo manager leaves them out, and the view does not take the
// commit for a write from outside it.
export const PRUNE_ORIGIN = "track-changes-prune";

// How long a record rests before prune drops it when empty, or re-anchors its
// stale cursors, so that its author's other session has time to sync.
const SETTLE_MS = 60_000;

// A gap is not stored. It is the fragments that resolve to one offset, and its
// id only names it within one plan.
/**
 * @typedef {{ who: string, author: string }} Me
 * @typedef {{ from: number, to: number, insert: string }} Edit
 * @typedef {{ id?: string, change: string, text: string, rank?: number, stale?: boolean }} Fragment
 * @typedef {{ id: string, change: string, text: string, rank: number, stale: boolean }} ResolvedFragment
 * @typedef {{ id: string, who: string, author: string, run: string | null, at: number, from: number, to: number }} Change
 * @typedef {Change & { stale: boolean, staleStart?: boolean, staleEnd?: boolean, hasCursor: boolean, legacy?: boolean, orphan?: boolean }} ResolvedChange
 * @typedef {{ id: string, at: number, fragments: Fragment[] }} Gap
 * @typedef {{ id: string, at: number, fragments: ResolvedFragment[], stale: boolean, relocated?: boolean }} ResolvedGap
 * @typedef {{ id: string, change: string, text: string, rank: number, at: number, stale: boolean, who: any, author: any, run: any, when: any }} OrphanFragment
 * @typedef {{ changes: Change[], gaps: Gap[] }} FileState
 * @typedef {Change & { deleted: string }} Row
 * @typedef {Change & { state: "kept" | "set" | "removed", emptied?: boolean, orphan?: boolean, legacy?: boolean, stale?: boolean, staleStart?: boolean, staleEnd?: boolean, hasCursor?: boolean }} PlannedChange
 * @typedef {Gap & { state: "kept" | "set" | "removed" }} PlannedGap
 * @typedef {{ changes: PlannedChange[], gaps: PlannedGap[] }} PlannedState
 */

// ---------------------------------------------------------------------------
// Planner (pure)

/**
 * Plans a batch of edits against the records of one file.
 *
 * `edits` are in the coordinates of `before`, ascending and non-overlapping,
 * and are planned in order with a running adjustment. Positions in the result
 * are in the coordinates of the text after the batch. Removed items keep their
 * last values. With `untracked` the edits make no change of mine and record
 * nothing; the spans and gaps still follow the text. Adjacent pieces of one
 * change join into one fragment only while neither is stored yet.
 *
 * @param {string} before
 * @param {FileState} state
 * @param {Edit[]} edits
 * @param {Me} me
 * @param {{ run?: string | null, now: number, mintId: () => string, untracked?: boolean }} opts
 * @returns {PlannedState}
 */
export function planEdits(before, state, edits, me, { run = null, now, mintId, untracked = false }) {
  let cur = before;
  let changes = state.changes.map((c) => ({ ...c, state: "kept" }));
  let gaps = state.gaps.map((g) => ({ ...g, fragments: g.fragments.map((f) => ({ ...f })), state: "kept" }));
  const originalChanges = new Set(state.changes.map((c) => c.id));
  const originalGaps = new Set(state.gaps.map((g) => g.id));
  const removedChanges = new Map();
  const removedGaps = new Map();
  let adj = 0;
  for (const edit of edits) {
    const ef = edit.from + adj;
    const et = edit.to + adj;
    const insert = edit.insert;
    if (ef === et && insert.length === 0) continue;
    const step = planOne(cur, changes, gaps, ef, et, insert, me, run, now, mintId, untracked);
    const stepChanges = new Set(step.changes.map((x) => x.id));
    const stepGaps = new Set(step.gaps.map((x) => x.id));
    for (const c of changes) if (!stepChanges.has(c.id) && originalChanges.has(c.id)) removedChanges.set(c.id, { ...c, state: "removed" });
    for (const g of gaps) if (!stepGaps.has(g.id) && originalGaps.has(g.id)) removedGaps.set(g.id, { ...g, state: "removed" });
    changes = step.changes;
    gaps = step.gaps;
    cur = cur.slice(0, ef) + insert + cur.slice(et);
    adj += insert.length - (et - ef);
  }
  for (const c of changes) if (!originalChanges.has(c.id) && c.state === "kept") c.state = "set";
  for (const g of gaps) if (!originalGaps.has(g.id) && g.state === "kept") g.state = "set";
  return {
    changes: [...changes, ...removedChanges.values()],
    gaps: [...gaps, ...removedGaps.values()],
  };
}

/**
 * Plan the local text-changing transactions from one CodeMirror update as a
 * single tracked-change batch. Each batch is expressed in the coordinates of
 * its own starting source; plans are chained and the writer persists the
 * final state once. Keeping this orchestration here lets the existing writer
 * remain responsible for transaction ordering and persistence without making
 * tracking decisions depend on CodeMirror types.
 *
 * @param {PlannedState | FileState} initial Resolved tracking state
 * @param {Array<{ before: string, edits: Edit[] }>} batches
 * @param {{ who: string, author: string }} me
 * @param {{ run?: string | null, now: number, mintId: () => string, untracked?: boolean }} opts
 */
export function planEditBatches(initial, batches, me, opts) {
  let state = initial;
  const touched = new Set();
  let onlyBatchEdits = null;
  for (const batch of batches) {
    // The caller supplies each transaction's exact start text. Retaining this
    // in the plan makes the CodeMirror adapter's ordering explicit.
    const plan = planEdits(batch.before, state, batch.edits, me, opts);
    for (const item of [...plan.changes, ...plan.gaps]) if (item.state !== "kept") touched.add(item.id);
    state = {
      changes: plan.changes.filter((change) => change.state !== "removed"),
      gaps: plan.gaps.filter((gap) => gap.state !== "removed"),
    };
    onlyBatchEdits = batch.edits;
  }
  return { state, touched, batches: batches.length, batchEdits: batches.length === 1 ? onlyBatchEdits : null };
}

function hasSpan(c) {
  return c.to > c.from;
}

function planOne(cur, changes, gaps, ef, et, insert, me, run, now, mintId, untracked) {
  const len = insert.length;
  const delta = len - (et - ef);
  // Own changes this edit touches: a span overlapping or adjacent, or a
  // fragment in a gap inside the closed range.
  const swallowedGaps = gaps.filter((g) => g.at >= ef && g.at <= et);
  // Looked up by id many times below. The first of two with one id wins, as a
  // linear search would have it.
  const byId = new Map();
  for (const c of changes) if (!byId.has(c.id)) byId.set(c.id, c);
  // The swallowed gaps by position, in their order, for the walk below.
  const swallowedAt = new Map();
  for (const g of swallowedGaps) {
    const list = swallowedAt.get(g.at);
    if (list) list.push(g); else swallowedAt.set(g.at, [g]);
  }
  const owned = new Set();
  // A span of mine joins when it touches the edit. A change of mine with no
  // span joins when one of its fragments sits in a swallowed gap. A span of
  // mine elsewhere stays its own change: one change holds one span, and a
  // span never widens over text that is not its own.
  // Spans never merge: a change holds one span, and a record is never
  // emptied for another record's sake. Only the first own span touching
  // the edit takes it; another own span there is handled like any other
  // span, so it shrinks, splits or moves and keeps its record and its text.
  const touching = changes.filter((c) => c.who === me.who && hasSpan(c) && c.from <= et && c.to >= ef)
    .sort((a, b) => a.from - b.from || (a.id < b.id ? -1 : 1));
  if (touching.length > 0) owned.add(touching[0].id);
  for (const g of swallowedGaps) for (const f of g.fragments) {
    const c = byId.get(f.change);
    // A fragment read as a change of its own is not joined: it has no record
    // to merge into, and it never leaves the gap it is in.
    if (c && c.who === me.who && !hasSpan(c) && !c.orphan) owned.add(c.id);
  }
  // Pure deletion of text inside inserted spans only, by nobody of mine: the
  // spans shrink and nothing is recorded, unless original text is involved.
  // Which span covers each character of the edit: the first of them in the
  // order of `changes`, which is what decides where an overlapping pair ends.
  // Only spans reaching into the range matter, and most edits have none. Each
  // character is filled once, by the first span to cover it, and a jump table
  // skips what is filled, so the cost is the range plus the spans.
  let cover = null;
  if (et > ef) {
    const reaching = changes.filter((c) => hasSpan(c) && c.from < et && c.to > ef);
    if (reaching.length > 0) {
      cover = new Array(et - ef).fill(undefined);
      const jump = new Int32Array(et - ef + 1);
      for (let i = 0; i <= et - ef; i++) jump[i] = i;
      const find = (i) => {
        while (jump[i] !== i) { jump[i] = jump[jump[i]]; i = jump[i]; }
        return i;
      };
      for (const c of reaching) {
        const end = Math.min(c.to, et) - ef;
        for (let i = find(Math.max(c.from, ef) - ef); i < end; i = find(i)) { cover[i] = c; jump[i] = i + 1; }
      }
    }
  }
  const spanAt = (p) => (cover ? cover[p - ef] : undefined);
  const originalRuns = [];
  {
    let p = ef;
    while (p < et) {
      const s = spanAt(p);
      if (s) { p = Math.min(et, s.to); continue; }
      let q = p;
      while (q < et && !spanAt(q)) q++;
      originalRuns.push({ from: p, to: q });
      p = q;
    }
  }
  // Is there anything to record? Original text deleted, or text inserted.
  // An untracked edit records nothing and makes no change of mine; it still
  // moves, shrinks and splits spans and merges the gaps it collapses, so the
  // records keep describing the text.
  const records = !untracked && (originalRuns.length > 0 || len > 0);
  if (untracked) owned.clear();
  let mine = null;
  if (records) {
    const first = [...owned].map((id) => byId.get(id)).sort((a, b) => a.from - b.from)[0];
    mine = first
      ? { ...first, run: run ?? first.run, at: now, state: "set" }
      : { id: mintId(), who: me.who, author: me.author, run, at: now, from: ef, to: ef, state: "set" };
  }
  // Build the merged gap: walk ef..et, gaps at p then the original char at p.
  // With text inserted, what sat at `et` was after the deleted text and goes
  // after the new span; everything else goes before it. When a span or a
  // fragment of mine sits at `et` it joins the new change, and then the whole
  // of what sat there goes before the span: my deleted text belongs with it.
  const ownAtEnd = changes.some((c) => c.who === me.who && hasSpan(c) && c.from === et && owned.has(c.id))
    || swallowedGaps.some((g) => g.at === et && g.fragments.some((f) => owned.has(f.change)));
  const splitAtEnd = len > 0 && !ownAtEnd;
  const merged = [];
  const after = [];
  // Adjacent pieces of one change join into one fragment only while neither is
  // stored yet. A stored fragment is never rewritten or dropped here: its
  // author's other session may be extending it, or a reviewer deciding its
  // change, at this very moment, and either write would be lost. A stored
  // fragment keeps its id and rank through the walk, so writing the gap back
  // changes nothing about it unless the order asks for it.
  const pushFragment = (list, change, text, id, rank) => {
    const last = list[list.length - 1];
    if (last && last.change === change && !last.id && !id) last.text += text;
    else list.push({ change, text, ...(id ? { id } : {}), ...(typeof rank === "number" ? { rank } : {}) });
  };
  for (let p = ef; p <= et; p++) {
    const target = splitAtEnd && p === et ? after : merged;
    // Untracked edits can leave two gaps on one point; every one of them is taken.
    for (const g of swallowedAt.get(p) ?? []) for (const f of g.fragments) pushFragment(target, mine && owned.has(f.change) ? mine.id : f.change, f.text, f.id, f.rank);
    if (p < et && !spanAt(p) && records) pushFragment(merged, mine.id, cur[p]);
  }
  // Spans.
  const outChanges = [];
  const newSpans = [];
  for (const c of changes) {
    if (mine && owned.has(c.id)) {
      // Mine, or an own deletion whose fragments now carry the merged id. The
      // latter's record stays, untouched and empty: another session of the
      // author may be adding to it at this moment, and prune drops it once it
      // has rested empty.
      if (c.id !== mine.id) outChanges.push({ ...c, from: ef + len, to: ef + len, emptied: true });
      continue;
    }
    if (!hasSpan(c)) {
      // A pure-deletion change: its place follows its fragments. Keep it unless
      // all its fragments vanished (handled below).
      outChanges.push(c);
      continue;
    }
    // A span whose boundary sits exactly where text is inserted is written
    // again: a cursor left on a deleted character there could drift across
    // the new text, and the write re-pins it only if it did.
    if (c.to <= ef) { outChanges.push(len > 0 && c.to === ef ? { ...c, state: "set" } : c); continue; }
    if (c.from >= et) { outChanges.push({ ...c, from: c.from + delta, to: c.to + delta, ...(len > 0 && c.from === et ? { state: "set" } : {}) }); continue; }
    // Foreign span overlapping the edit.
    if (c.from < ef && c.to > et && len > 0) {
      // Split around the inserted text.
      outChanges.push({ ...c, to: ef, state: "set" });
      newSpans.push({ ...c, id: mintId(), from: ef + len, to: c.to + delta, state: "set" });
      continue;
    }
    const from = c.from < ef ? c.from : ef + len;
    const to = c.to > et ? c.to + delta : (c.from < ef ? ef : ef + len);
    if (to > from) outChanges.push({ ...c, from, to, state: "set" });
    else {
      // The whole span went from this view. The record stays, untouched: its
      // author, in this or another session, may be extending it at this
      // moment, and a stale cursor resolves to the right place anyway. Prune
      // drops it once it has rested empty for a while.
      outChanges.push({ ...c, from: ef + len, to: ef + len, emptied: true });
    }
  }
  outChanges.push(...newSpans);
  if (mine) {
    // The merged span: my overlapping spans plus the inserted text.
    let from = ef;
    let to = ef + len;
    for (const id of owned) {
      const c = byId.get(id);
      if (!hasSpan(c)) continue;
      if (c.from < from) from = c.from;
      if (c.to > et) to = Math.max(to, c.to + delta);
    }
    mine.from = from;
    mine.to = to;
    outChanges.push(mine);
  }
  // Gaps.
  const outGaps = [];
  for (const g of gaps) {
    if (g.at < ef) { outGaps.push(g); continue; }
    if (g.at > et) { outGaps.push({ ...g, at: g.at + delta }); continue; }
  }
  const ids = swallowedGaps.map((g) => g.id);
  if (merged.length > 0) {
    // One gap per position: gaps already at the span's start, which held text
    // replaced by its earlier part, take the new fragments after their own.
    const pos = mine ? mine.from : ef;
    const there = outGaps.filter((g) => g.at === pos);
    if (there.length > 0) {
      const list = [];
      for (const g of there) for (const f of g.fragments) pushFragment(list, f.change, f.text, f.id, f.rank);
      for (const f of merged) pushFragment(list, f.change, f.text, f.id, f.rank);
      const rest = outGaps.filter((g) => g.at !== pos);
      rest.push({ ...there[0], fragments: list, state: "set" });
      outGaps.length = 0;
      outGaps.push(...rest);
    } else outGaps.push({ id: ids.shift() ?? mintId(), at: pos, fragments: merged, state: "set" });
  }
  if (after.length > 0) {
    outGaps.push({ id: ids.shift() ?? mintId(), at: ef + len, fragments: after, state: "set" });
  }
  // The changes that merged into mine are gone; their fragments anywhere
  // else now belong to mine.
  if (mine) {
    for (let i = 0; i < outGaps.length; i++) {
      const g = outGaps[i];
      if (!g.fragments.some((f) => owned.has(f.change) && f.change !== mine.id)) continue;
      const list = [];
      for (const f of g.fragments) pushFragment(list, owned.has(f.change) ? mine.id : f.change, f.text, f.id, f.rank);
      outGaps[i] = { ...g, fragments: list, state: "set" };
    }
  }
  // A change with no span and no fragment is gone.
  const referenced = new Set(outGaps.flatMap((g) => g.fragments.map((f) => f.change)));
  // A change whose span went but whose deletions remain is a deletion now,
  // not an empty record.
  for (const c of outChanges) if (c.emptied && referenced.has(c.id)) delete c.emptied;
  const live = outChanges.filter((c) => hasSpan(c) || referenced.has(c.id) || c.emptied);
  live.sort((a, b) => a.from - b.from || a.to - b.to);
  outGaps.sort((a, b) => a.at - b.at);
  // Pure-deletion changes take their place from their first fragment.
  const firstGap = new Map();
  for (const g of outGaps) for (const f of g.fragments) if (!firstGap.has(f.change)) firstGap.set(f.change, g);
  for (const c of live) if (!hasSpan(c)) {
    const g = firstGap.get(c.id);
    if (g && c.from !== g.at) { c.from = g.at; c.to = g.at; }
  }
  return { changes: live, gaps: outGaps };
}

// ---------------------------------------------------------------------------
// Reading
//
// Stored records:
//   change:   { kind: "change", file, who, author, run, at, start, end }
//   fragment: { kind: "fragment", file, change, text, start, rank }
// A fragment is one piece of deleted text, anchored by a cursor on the
// character after it (or the end of the text) and ordered among the fragments
// at the same point by `rank`. Gaps are derived on read: the fragments that
// resolve to one offset, in rank order. No record is ever moved between
// gaps, so two peers writing near one point never overwrite each other's
// fragments; each writes its own records. Records of the earlier model (plain
// values with no `kind`) are read as the change and fragments they stand for
// (`expandLegacy`).

// Whether two encoded cursors sit on the same character (or both at the end)
// on the same side. Encodings differ with the offset they were made at, so
// they are compared by what they are attached to.
function sameCursor(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  try {
    const x = loroClasses.Cursor.decode(a);
    const y = loroClasses.Cursor.decode(b);
    return JSON.stringify([x.pos() ?? null, x.side(), x.containerId()]) === JSON.stringify([y.pos() ?? null, y.side(), y.containerId()]);
  } catch {
    return false;
  }
}

// Order at one point: by rank, then by id. Ranks are kept in document order
// by every planner that touches the point; two peers that collapse separate
// points onto one at the same moment can leave ranks that interleave, which
// misorders but never loses text.
const byRank = (a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Resolves every record of a file to offsets. Gaps are derived here: the
 * fragments that resolve to one offset, in rank order. A change's `stale` flag
 * is set when one of its cursors pointed at a deleted character, and a gap's
 * when one of its fragments did. Records that do not resolve are left out.
 * A fragment whose change is gone is read as a change of its own, under its
 * own id, when it has an author; `orphans` are the others, which prune drops.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {Array<[string, any]> | null} [entries] Records already grouped for this file.
 * @returns {{ changes: ResolvedChange[], gaps: ResolvedGap[], orphans: OrphanFragment[] }}
 */
export function resolveFile(doc, fileId, entries = null) {
  const text = fileText(doc, fileId);
  if (!text) return { changes: [], gaps: [], orphans: [] };
  const body = text.toString();
  const changes = [];
  const fragments = [];
  // Records of the earlier model are plain values; they are read as the
  // change and fragments they stand for, and rewritten in the new form only
  // when something has to be written to them (`convertLegacy`).
  const legacy = legacyRecords(doc, fileId, entries);
  for (const { change: c, fragments: fs } of expandLegacy(legacy)) {
    for (const f of fs) {
      const pos = cursorPos(doc, text, f.start);
      if (!pos) continue;
      fragments.push({ ...f, at: pos.offset, stale: pos.stale });
    }
    let from = 0;
    let to = 0;
    let stale = false;
    let staleStart = false;
    let staleEnd = false;
    if (c.end instanceof Uint8Array) {
      const s0 = cursorPos(doc, text, c.start);
      const e0 = cursorPos(doc, text, c.end);
      if (!s0 || !e0) continue;
      from = s0.offset;
      staleStart = s0.stale;
      staleEnd = e0.stale;
      stale = staleStart || staleEnd;
      to = Math.max(from, e0.stale ? e0.offset : e0.offset + charWidth(body, e0.offset));
    }
    changes.push({ id: c.id, who: c.who, author: c.author, run: c.run ?? null, at: c.at, from, to, stale, staleStart, staleEnd, hasCursor: true, legacy: true });
  }
  const records = entries ?? doc.getMap(CHANGES).entries();
  for (const [id, entry] of records) {
    if (!(entry instanceof loroClasses.LoroMap)) continue;
    const value = /** @type {any} */ (entry);
    if (value.get("file") !== fileId) continue;
    if (value.get("kind") === "fragment") {
      // Records are map containers: anchor, rank and text are separate keys,
      // so a peer re-anchoring a fragment and its author extending it at the
      // same time both keep their write, and two peers moving the two ends of
      // one span each keep theirs.
      const start = value.get("start");
      const change = value.get("change");
      const deleted = value.get("text");
      const rank = value.get("rank");
      if (!(start instanceof Uint8Array) || typeof change !== "string" || typeof deleted !== "string" || deleted === "") continue;
      const pos = cursorPos(doc, text, start);
      if (!pos) continue;
      fragments.push({ id, change, text: deleted, rank: typeof rank === "number" ? rank : 0, at: pos.offset, stale: pos.stale, who: value.get("who"), author: value.get("author"), run: value.get("run") ?? null, when: value.get("at") });
    } else {
      if (value.get("kind") !== "change") continue;
      const startBytes = value.get("start");
      const endBytes = value.get("end");
      let from = 0;
      let to = 0;
      let stale = false;
      let staleStart = false;
      let staleEnd = false;
      if (startBytes instanceof Uint8Array) {
        const s = cursorPos(doc, text, startBytes);
        if (!s) continue;
        from = s.offset;
        to = from;
        staleStart = s.stale;
        stale = s.stale;
        if (endBytes instanceof Uint8Array) {
          const e = cursorPos(doc, text, endBytes);
          if (!e) continue;
          staleEnd = e.stale;
          if (e.stale) stale = true;
          to = e.stale ? e.offset : e.offset + charWidth(body, e.offset);
          if (to < from) to = from;
        }
      }
      changes.push({ id, who: value.get("who"), author: value.get("author"), run: value.get("run") ?? null, at: value.get("at"), from, to, stale, staleStart, staleEnd, hasCursor: startBytes instanceof Uint8Array });
    }
  }
  // A fragment whose change is gone was written while someone accepted that
  // change. The deletion it records is still pending, so it is read as a
  // change of its own, under the fragment's id, and decided like any other.
  // Nothing is written for that: every reader derives the same row.
  const known = new Set(changes.map((c) => c.id));
  for (const f of /** @type {any[]} */ (fragments)) {
    if (known.has(f.change) || typeof f.who !== "string") continue;
    f.change = f.id;
    known.add(f.id);
    changes.push({ id: f.id, who: f.who, author: f.author ?? f.who, run: f.run ?? null, at: typeof f.when === "number" ? f.when : 0, from: f.at, to: f.at, stale: f.stale, hasCursor: false, orphan: true });
  }
  const live = fragments.filter((f) => known.has(f.change));
  // A fragment never sits inside a span in one peer's sequence of edits, but
  // a span extended leftward by its author while another peer anchored a
  // fragment on its first character leaves one there after they sync. The
  // deleted text preceded the span's then first character, so it belongs
  // before the span.
  // Search sorted non-overlapping spans in logarithmic time. Overlapping
  // spans retain the old first-in-changes behavior through the fallback.
  const spans = live.length === 0 ? [] : changes.filter((c) => c.to > c.from).sort((a, b) => a.from - b.from);
  let nonOverlapping = true;
  for (let i = 1; i < spans.length; i++) if (spans[i].from < spans[i - 1].to) { nonOverlapping = false; break; }
  for (const f of live) {
    let inside;
    if (nonOverlapping) {
      let lo = 0;
      let hi = spans.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (spans[mid].from < f.at) lo = mid + 1;
        else hi = mid;
      }
      const candidate = spans[lo - 1];
      if (candidate && f.at < candidate.to) inside = candidate;
    } else inside = changes.find((c) => c.to > c.from && c.from < f.at && f.at < c.to);
    if (inside) {
      f.at = inside.from;
      f.relocated = true;
    }
  }
  const gaps = [];
  for (const f of live.sort((x, y) => x.at - y.at || byRank(x, y))) {
    const last = gaps[gaps.length - 1];
    if (last && last.at === f.at) {
      last.fragments.push({ id: f.id, change: f.change, text: f.text, rank: f.rank, stale: f.stale });
      if (f.stale) last.stale = true;
      if (f.relocated) last.relocated = true;
    } else gaps.push({ id: `gap@${f.at}`, at: f.at, fragments: [{ id: f.id, change: f.change, text: f.text, rank: f.rank, stale: f.stale }], stale: f.stale, ...(f.relocated ? { relocated: true } : {}) });
  }
  const out = [];
  const offsets = firstGapOffsets(gaps);
  for (const c of changes) {
    if (c.to === c.from) {
      const offset = offsets.get(c.id);
      if (offset === undefined) continue;
      c.from = offset;
      c.to = offset;
    }
    out.push(c);
  }
  out.sort((a, b) => a.from - b.from || a.to - b.to || (a.id < b.id ? -1 : 1));
  return { changes: out, gaps, orphans: fragments.filter((f) => !known.has(f.change)) };
}

// A file's resolved state is a pure function of the document version, and
// resolving it costs time in proportion to the document's edit history, so it
// is kept per document and file, tagged with the version it was read at.
// `opCount` moves with every op, pending ones included. Whoever moves the
// version either hands over the exact new state (`adoptResolved`) or the next
// read finds the tag behind and resolves again. Callers get the cached object
// itself and must not change it.
/** @type {WeakMap<object, Map<string, { clock: number, state: any }>>} */
const resolvedCache = new WeakMap();

/**
 * `resolveFile`, read at most once per document version. The result is shared:
 * treat it as read-only.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {Array<[string, any]> | null} [entries] Records already grouped for this file.
 * @returns {{ changes: ResolvedChange[], gaps: ResolvedGap[], orphans: OrphanFragment[] }}
 */
export function resolveFileCached(doc, fileId, entries = null) {
  const clock = doc.opCount();
  const entry = resolvedCache.get(doc)?.get(fileId);
  if (entry && entry.clock === clock) return entry.state;
  const state = resolveFile(doc, fileId, entries);
  adoptAt(doc, fileId, clock, state);
  return state;
}

function adoptAt(doc, fileId, clock, state) {
  let files = resolvedCache.get(doc);
  if (!files) resolvedCache.set(doc, (files = new Map()));
  files.set(fileId, { clock, state });
}

/**
 * Stores a state the caller derived for the document's current version, so the
 * next read of it costs nothing. The caller vouches that it equals what
 * `resolveFile` would return now.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {{ changes: ResolvedChange[], gaps: ResolvedGap[], orphans?: OrphanFragment[] }} state
 */
export function adoptResolved(doc, fileId, state) {
  adoptAt(doc, fileId, doc.opCount(), { ...state, orphans: state.orphans ?? [] });
}

/**
 * The state after edits that touch no change span and no gap: everything after
 * an edit only moves. Returns null when an edit touches a span or a gap, which
 * is for `planEdits` to settle. The edits are those of one transaction, in the
 * coordinates before it, in order.
 *
 * @param {{ changes: ResolvedChange[], gaps: ResolvedGap[], orphans?: OrphanFragment[] }} state
 * @param {Edit[]} edits
 */
export function shiftResolved(state, edits) {
  const cuts = [];
  for (const e of edits) {
    for (const c of state.changes) {
      if (c.to > c.from ? c.from <= e.to && c.to >= e.from : c.from >= e.from && c.from <= e.to) return null;
    }
    for (const g of state.gaps) if (g.at >= e.from && g.at <= e.to) return null;
    cuts.push([e.to, e.insert.length - (e.to - e.from)]);
  }
  const map = (p) => {
    let d = 0;
    for (const [to, delta] of cuts) if (p > to) d += delta;
    return p + d;
  };
  return {
    changes: state.changes.map((c) => ({ ...c, from: map(c.from), to: map(c.to) })),
    gaps: state.gaps.map((g) => {
      const at = map(g.at);
      return { ...g, id: `gap@${at}`, at };
    }),
    orphans: state.orphans ?? [],
  };
}

// The plain-value records of the earlier model in one file, by id.
function legacyRecords(doc, fileId, entries = null) {
  /** @type {Map<string, any>} */
  const out = new Map();
  for (const [id, entry] of entries ?? doc.getMap(CHANGES).entries()) {
    const value = /** @type {any} */ (entry);
    if (!value || value instanceof loroClasses.LoroMap || value.file !== fileId) continue;
    if (typeof value.deleted !== "string" || !(value.start instanceof Uint8Array)) continue;
    out.set(id, value);
  }
  return out;
}

// What the earlier model's records stand for: one change per record, and the
// deleted texts as fragments at the anchor of the record that holds them
// outermost, in the order the records' `points` give. Fragment ids derive
// from that outer record and the index, so every peer names them alike.
/**
 * @param {Map<string, any>} records
 * @returns {{ change: any, fragments: any[] }[]}
 */
function expandLegacy(records) {
  const pointed = new Set();
  for (const v of records.values()) for (const p of v.points ?? []) if (records.has(p?.id)) pointed.add(p.id);
  const out = [];
  const visited = new Set();
  /** @param {string} id @returns {{ change: string, text: string }[]} */
  const expand = (id) => {
    const v = records.get(id);
    if (!v || visited.has(id)) return [];
    visited.add(id);
    const points = (v.points ?? []).filter((/** @type {any} */ p) => p && records.has(p.id) && typeof p.at === "number");
    const inner = new Set();
    for (const p of points) for (const q of records.get(p.id).points ?? []) if (q) inner.add(q.id);
    const kept = points.filter((p) => !inner.has(p.id)).sort((a, b) => a.at - b.at);
    /** @type {{ change: string, text: string }[]} */
    const pieces = [];
    let cursor = 0;
    for (const p of kept) {
      if (p.at > cursor) pieces.push({ change: id, text: v.deleted.slice(cursor, p.at) });
      pieces.push(...expand(p.id));
      cursor = Math.max(cursor, p.at);
    }
    if (cursor < v.deleted.length) pieces.push({ change: id, text: v.deleted.slice(cursor) });
    return pieces;
  };
  for (const [id, v] of records) {
    const change = { id, who: v.who, author: v.author, run: v.run ?? null, at: v.at, start: v.start, end: v.end ?? null };
    if (pointed.has(id)) { out.push({ change, fragments: [] }); continue; }
    const fragments = expand(id).map((f, i) => ({ id: `${id}:${i}`, change: f.change, text: f.text, rank: i, start: v.start, legacy: id }));
    out.push({ change, fragments });
  }
  return out;
}

// Rewrites one outer legacy record, and the records it points at, as
// containers: the change records under their own ids and the fragments under
// their derived ids. Deletes the plain records. Returns false when `id` is
// not a legacy record of the file.
function convertLegacy(doc, fileId, id) {
  const records = legacyRecords(doc, fileId);
  if (!records.has(id)) return false;
  const expanded = expandLegacy(records);
  // The outer record holding this id's fragments, which may be another one.
  const outer = expanded.find((e) => e.change.id === id && e.fragments.length > 0)
    ?? expanded.find((e) => e.fragments.some((f) => f.change === id))
    ?? expanded.find((e) => e.change.id === id);
  const group = [outer, ...expanded.filter((e) => e !== outer && outer.fragments.some((f) => f.change === e.change.id))];
  const map = doc.getMap(CHANGES);
  for (const { change: c } of group) {
    map.delete(c.id);
    const record = map.setContainer(c.id, new loroClasses.LoroMap());
    record.set("kind", "change");
    record.set("file", fileId);
    record.set("who", c.who);
    record.set("author", c.author);
    record.set("run", c.run ?? null);
    record.set("at", c.at);
    record.set("start", c.end ? c.start : null);
    record.set("end", c.end ?? null);
  }
  const owners = new Map(group.map((e) => [e.change.id, e.change]));
  for (const f of outer.fragments) {
    const record = map.setContainer(f.id, new loroClasses.LoroMap());
    record.set("kind", "fragment");
    record.set("file", fileId);
    const o = owners.get(f.change);
    record.set("who", o?.who ?? "");
    record.set("author", o?.author ?? "");
    record.set("run", o?.run ?? null);
    record.set("at", o?.at ?? 0);
    record.set("change", f.change);
    record.set("text", f.text);
    record.set("start", f.start);
    record.set("rank", f.rank);
  }
  return true;
}

// Makes sure the record `id` (a change id, or a fragment id `<legacy>:<i>`)
// is a container, converting its legacy record first if need be.
function materialize(doc, fileId, id) {
  const map = doc.getMap(CHANGES);
  if (map.get(id) instanceof loroClasses.LoroMap) return;
  const colon = id.lastIndexOf(":");
  const legacyId = map.get(id) !== undefined ? id : colon > 0 ? id.slice(0, colon) : id;
  convertLegacy(doc, fileId, legacyId);
}

function deletedByChange(gaps) {
  const deleted = new Map();
  for (const g of gaps) for (const f of g.fragments) {
    deleted.set(f.change, (deleted.get(f.change) ?? "") + f.text);
  }
  return deleted;
}

/**
 * The pending changes of one file as offsets into its current text, one row
 * each. `deleted` is the concatenation of the change's fragments in document
 * order.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {Array<[string, any]> | null} [entries] Records already grouped for this file.
 * @returns {Row[]}
 */
export function resolveChanges(doc, fileId, entries = null) {
  const { changes, gaps } = resolveFileCached(doc, fileId, entries);
  const deleted = gaps.length ? deletedByChange(gaps) : null;
  return changes.map(({ stale, staleStart, staleEnd, hasCursor, legacy, ...c }) => ({ ...c, deleted: deleted?.get(c.id) ?? "" }));
}

/**
 * Every pending change in every file, each with the text it inserted.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 */
export function listChanges(doc) {
  const out = [];
  const grouped = new Map();
  // Bucket both record formats once. A per-file resolve then sees just this
  // file's records, while preserving the map's insertion order within it.
  for (const [id, value] of doc.getMap(CHANGES).entries()) {
    const file = value instanceof loroClasses.LoroMap ? value.get("file") : /** @type {any} */ (value)?.file;
    if (typeof file !== "string") continue;
    let bucket = grouped.get(file);
    if (!bucket) grouped.set(file, (bucket = []));
    bucket.push([id, value]);
  }
  for (const [file, records] of grouped) {
    const text = fileText(doc, file);
    if (!text) continue;
    const body = text.toString();
    for (const c of resolveChanges(doc, file, records)) out.push({ ...c, file, inserted: body.slice(c.from, c.to) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Writing

// Writes a change record: a new container, or only the keys of an existing
// one that changed. A cursor is rewritten only when it sits on another
// character now, so a peer that moved one end of the span and its author who
// moved the other both keep their write. With `heal`, a stale cursor is
// written again too, which settles it onto a live character.
function writeChange(doc, text, fileId, c, heal = false) {
  let start = null;
  let end = null;
  if (c.to > c.from) {
    const body = text.toString();
    start = cursorAt(text, c.from, -1, body);
    end = cursorAt(text, lastCharStart(body, c.to), 1, body);
    if (!start || !end) return false;
  }
  const map = doc.getMap(CHANGES);
  materialize(doc, fileId, c.id);
  let record = map.get(c.id);
  if (!(record instanceof loroClasses.LoroMap)) {
    record = map.setContainer(c.id, new loroClasses.LoroMap());
    record.set("kind", "change");
    record.set("file", fileId);
  }
  const put = (key, value) => { if (record.get(key) !== value) record.set(key, value); };
  put("who", c.who);
  put("author", c.author);
  put("run", c.run ?? null);
  put("at", c.at);
  // A cursor is rewritten only when its side of the span would resolve to
  // another offset than the stored one does: a stale cursor on a deleted
  // character already resolves to the right place (a stale end to the
  // exclusive end itself), so a span that shrank needs no write at all, and
  // the peer that shrank it and its author who extended its other end at the
  // same moment both keep their write. Nothing is written over a cursor with
  // null: a span emptied in this view may have grown in another.
  if (start) {
    if (heal && typeof c.staleStart === "boolean" && typeof c.staleEnd === "boolean") {
      // `resolveFile` already read both ends, so nothing is resolved here:
      // resolving a stale cursor commits whatever is pending, and prune must
      // leave its writes for the caller's commit. The span it resolved is `c`.
      const has = record.get("start") instanceof Uint8Array && record.get("end") instanceof Uint8Array;
      if (!has || c.staleStart) record.set("start", start.encode());
      if (!has || c.staleEnd) record.set("end", end.encode());
    } else {
      const have = resolvedSpan(doc, text, record);
      const staleStart = heal && cursorPos(doc, text, record.get("start"))?.stale;
      const staleEnd = heal && cursorPos(doc, text, record.get("end"))?.stale;
      if (!have || have.from !== c.from || staleStart) record.set("start", start.encode());
      if (!have || have.to !== c.to || staleEnd) record.set("end", end.encode());
    }
  } else if (record.get("start") === undefined) {
    record.set("start", null);
    record.set("end", null);
  }
  return true;
}

// The span the stored cursors resolve to now, or null without a span.
function resolvedSpan(doc, text, record) {
  const startBytes = record.get("start");
  const endBytes = record.get("end");
  if (!(startBytes instanceof Uint8Array) || !(endBytes instanceof Uint8Array)) return null;
  const s = cursorPos(doc, text, startBytes);
  const e = cursorPos(doc, text, endBytes);
  if (!s || !e) return null;
  const to = e.stale ? e.offset : e.offset + charWidth(text.toString(), e.offset);
  return { from: s.offset, to: Math.max(to, s.offset) };
}

// Sets `key` to `bytes` unless the stored cursor already resolves to `offset`.
function moveCursor(doc, text, record, key, bytes, offset) {
  const stored = record.get(key);
  if (stored instanceof Uint8Array) {
    if (sameCursor(stored, bytes)) return;
    const pos = cursorPos(doc, text, stored);
    if (pos && pos.offset === offset) return;
  }
  record.set(key, bytes);
}

// Ranks for the fragments of one gap, in order. Fragments that already carry
// ranks in rising order keep them; the others take values between their
// neighbours, so a peer that adds a fragment beside one of ours does not
// have to move ours.
function rankGap(fragments) {
  const have = fragments.map((f) => (typeof f.rank === "number" ? f.rank : null));
  // Longest rising run of existing ranks keeps its values.
  const n = have.length;
  const best = new Array(n).fill(1);
  const prev = new Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (have[i] === null) { best[i] = 0; continue; }
    for (let j = 0; j < i; j++) if (have[j] !== null && have[j] < have[i] && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j; }
  }
  let end = -1;
  for (let i = 0; i < n; i++) if (best[i] > 0 && (end < 0 || best[i] > best[end])) end = i;
  const keep = new Set();
  for (let i = end; i >= 0; i = prev[i]) keep.add(i);
  const out = new Array(n);
  for (const i of keep) out[i] = have[i];
  for (let i = 0; i < n; i++) {
    if (keep.has(i)) continue;
    let lo = -Infinity;
    for (let j = i - 1; j >= 0; j--) if (out[j] !== undefined) { lo = out[j]; break; }
    let hi = Infinity;
    for (let j = i + 1; j < n; j++) if (keep.has(j)) { hi = out[j]; break; }
    out[i] = lo === -Infinity && hi === Infinity ? 0 : lo === -Infinity ? hi - 1 : hi === Infinity ? lo + 1 : (lo + hi) / 2;
    // Precision gone between two neighbours: push the rest up instead.
    if (out[i] <= lo || out[i] >= hi) { out[i] = lo + 1; for (let j = i + 1; j < n; j++) if (keep.has(j)) keep.delete(j); }
  }
  return out;
}

// Writes one fragment: a new container, or the keys of an existing one that
// changed. `owner` names the change the fragment belongs to, for the author
// fields a fragment carries so that it can be read as a change of its own if
// its change goes.
// A fragment of a legacy record is converted together with that record, and
// only when something about it changes.
function writeFragment(doc, text, id, fileId, f, startBytes, at, rank, owner, heal = false) {
  const map = doc.getMap(CHANGES);
  let record = map.get(id);
  if (!(record instanceof loroClasses.LoroMap)) {
    // A fragment of a legacy record (id `<legacy>:<i>`) is rewritten, with
    // the whole record it belongs to, only when something about it changes.
    const colon = id.lastIndexOf(":");
    const legacyId = colon > 0 ? id.slice(0, colon) : null;
    const legacy = legacyId ? legacyRecords(doc, fileId).get(legacyId) : undefined;
    if (legacy) {
      const index = Number(id.slice(colon + 1));
      const was = expandLegacy(legacyRecords(doc, fileId)).find((e) => e.change.id === legacyId)?.fragments[index];
      const same = !heal && was && was.change === f.change && was.text === f.text && was.rank === rank
        && (!startBytes || sameCursor(legacy.start, startBytes) || cursorPos(doc, text, legacy.start)?.offset === at);
      if (same) return;
      convertLegacy(doc, fileId, legacyId);
      record = map.get(id);
    }
  }
  if (!(record instanceof loroClasses.LoroMap)) {
    record = map.setContainer(id, new loroClasses.LoroMap());
    record.set("kind", "fragment");
    record.set("file", fileId);
    if (owner) {
      record.set("who", owner.who);
      record.set("author", owner.author);
      record.set("run", owner.run ?? null);
      record.set("at", owner.at);
    }
  }
  // A fragment read as its own change keeps pointing at the change it had.
  if (f.change !== id && record.get("change") !== f.change) record.set("change", f.change);
  if (record.get("text") !== f.text) record.set("text", f.text);
  if (startBytes) {
    if (heal && typeof f.stale === "boolean") {
      // Staleness was read by `resolveFile`; a live cursor already resolves to `at`.
      if (f.stale || !(record.get("start") instanceof Uint8Array)) record.set("start", startBytes);
    } else if (heal && cursorPos(doc, text, record.get("start"))?.stale) record.set("start", startBytes);
    else moveCursor(doc, text, record, "start", startBytes, at);
  }
  if (record.get("rank") !== rank) record.set("rank", rank);
}

// Writes the fragments of one gap at `at`: each its own record, with rank.
// A fragment with no id gets a fresh one.
// Returns false when no cursor can be made.
function writeGap(doc, text, fileId, at, fragments, owners = new Map(), heal = false) {
  const start = cursorAt(text, at, -1);
  if (!start) return false;
  const map = doc.getMap(CHANGES);
  const ranks = rankGap(fragments);
  const bytes = start.encode();
  fragments.forEach((f, i) => {
    if (!f.id) f.id = crypto.randomUUID();
    writeFragment(doc, text, f.id, fileId, f, bytes, at, ranks[i], owners.get(f.change), heal);
  });
  return true;
}

/**
 * Writes a plan against the file's current text: the gaps and changes marked
 * "set" get fresh cursors, and the records marked "removed" are deleted. Does
 * not commit. Returns the ids of the change records it wrote.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {PlannedState} plan
 * @returns {string[]}
 */
export function writePlanned(doc, fileId, plan) {
  const text = fileText(doc, fileId);
  if (!text) return [];
  const map = doc.getMap(CHANGES);
  const written = [];
  const live = new Set();
  for (const g of plan.gaps) if (g.state !== "removed") for (const f of g.fragments) if (f.id) live.add(f.id);
  const owners = new Map(plan.changes.filter((c) => c.state !== "removed").map((c) => /** @type {const} */ ([c.id, c])));
  for (const g of plan.gaps) {
    if (g.state === "removed") { for (const f of g.fragments) if (f.id && !live.has(f.id)) map.delete(f.id); }
    else if (g.state === "set") writeGap(doc, text, fileId, g.at, g.fragments, owners);
  }
  for (const c of plan.changes) {
    if (c.state === "removed") map.delete(c.id);
    else if (c.state === "set" && !c.orphan && writeChange(doc, text, fileId, c)) written.push(c.id);
  }
  return written;
}

/**
 * The plan a batch of local edits is written with, from the state before the
 * batch, the final state `planEdits` chained to, and `touched`, the ids of the
 * changes and gaps any step did not leave as it found them. Changes the batch
 * touched are set, the rest kept. A gap is kept when no step touched it and its
 * fragments are those of a gap before the batch, with the same ids, texts and
 * ranks: its cursors are anchored in the text and moved with it, so its records
 * are still right wherever the edits left it, and checking them again would
 * cost a cursor resolution per gap per keystroke. Every other gap is set, and a
 * fragment whose cursor and rank already hold is not written again. Gaps are
 * named by position, which moves between steps, so no gap is matched by its
 * place.
 *
 * @param {{ changes: any[], gaps: any[] }} before
 * @param {{ changes: any[], gaps: any[] }} state
 * @param {Set<string>} touched
 * @returns {PlannedState}
 */
export function plannedWrite(before, state, touched) {
  const kept = new Set(state.changes.map((change) => change.id));
  const was = new Map();
  for (const gap of before.gaps) if (gap.fragments.length && gap.fragments[0].id) was.set(gap.fragments[0].id, gap);
  const unchanged = (gap) => {
    if (touched.has(gap.id) || gap.fragments.length === 0) return null;
    const old = was.get(gap.fragments[0].id);
    if (!old || old.id !== gap.id || old.fragments.length !== gap.fragments.length) return null;
    for (let i = 0; i < gap.fragments.length; i++) {
      const f = gap.fragments[i];
      const o = old.fragments[i];
      if (!f.id || f.id !== o.id || f.change !== o.change || f.text !== o.text || f.rank !== o.rank) return null;
    }
    return old;
  };
  const same = new Set();
  const gaps = state.gaps.map((gap) => {
    const old = unchanged(gap);
    if (old) same.add(old);
    return { ...gap, state: old ? "kept" : "set" };
  });
  return {
    changes: [
      ...state.changes.map((change) => ({ ...change, state: touched.has(change.id) ? "set" : "kept" })),
      ...before.changes.filter((change) => !kept.has(change.id)).map((change) => ({ ...change, state: "removed" })),
    ],
    gaps: [
      ...gaps,
      ...before.gaps.filter((gap) => !same.has(gap)).map((gap) => ({ ...gap, state: "removed" })),
    ],
  };
}

/**
 * The state `resolveFile` would read back from what `writePlanned` just wrote
 * for `plan`, derived from the plan, the records and the edits instead of
 * resolving every record again. `before` is the state the plan was made
 * against, `written` what `writePlanned` returned, and `edits` those of the one
 * transaction the batch consists of, in its coordinates before it. A fragment's
 * rank is read from its record when its gap was written, since the writer may
 * have chosen it, and a new fragment's id is the one the writer gave it.
 *
 * What was not written is not taken from the plan: a kept change or gap keeps
 * the cursors it had, so its place is where the state before the batch has it,
 * moved by the edits, and the plan must agree. Returns null whenever that or
 * anything else does not obviously hold: no edits to move things by, an edit
 * touching a kept record, a record that did not get written, a fragment without
 * an id, a rank or a live change, a fragment inside a span, a record of the
 * earlier model, an orphan fragment. Then the caller resolves for itself,
 * because a state that is wrong draws wrong marks. Flags of staleness are
 * carried over and not recomputed; only `prune` reads them, and it resolves on
 * its own.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {PlannedState} plan
 * @param {string[]} written
 * @param {{ changes: ResolvedChange[], gaps: ResolvedGap[], orphans?: any[] }} before
 * @param {Edit[] | null} edits
 * @returns {{ changes: ResolvedChange[], gaps: ResolvedGap[], orphans: OrphanFragment[] } | null}
 */
export function writtenState(doc, plan, written, before, edits) {
  if (!edits || before.orphans?.length) return null;
  // A gap read at a span's start, though its cursor lies inside the span, is
  // shown where its cursor is not; an edit that splits the span moves it back
  // to the cursor, which no mapping of the shown position can follow. That
  // only arises from concurrent edits, so the state is resolved instead.
  if (before.gaps.some((g) => g.relocated)) return null;
  // Where a point before the batch is after it, or null when an edit touches
  // it, as `shiftResolved` reads touching.
  const moved = (from, to) => {
    for (const e of edits) if (from <= e.to && to >= e.from) return null;
    let d = 0;
    for (const e of edits) if (from > e.to) d += e.insert.length - (e.to - e.from);
    return d;
  };
  const was = new Map(before.changes.map((c) => [c.id, c]));
  const wasGap = new Map(before.gaps.map((g) => [g.id, g]));
  const map = doc.getMap(CHANGES);
  const wrote = new Set(written);
  const live = new Set();
  for (const c of plan.changes) {
    if (c.state === "removed") continue;
    if (c.legacy || c.orphan) return null;
    if (c.state === "set" && !wrote.has(c.id)) return null;
    if (c.state === "kept") {
      const old = was.get(c.id);
      if (!old || old.legacy) return null;
      const d = moved(old.from, old.to);
      if (d === null || old.from + d !== c.from || old.to + d !== c.to) return null;
    }
    live.add(c.id);
  }
  const byAt = new Map();
  for (const g of plan.gaps) {
    if (g.state === "removed") continue;
    if (g.state === "kept") {
      const old = wasGap.get(g.id);
      if (!old) return null;
      const d = moved(old.at, old.at);
      if (d === null || old.at + d !== g.at) return null;
    }
    let list = byAt.get(g.at);
    if (!list) byAt.set(g.at, (list = []));
    for (const f of g.fragments) {
      if (!f.id || typeof f.text !== "string" || f.text === "" || !live.has(f.change)) return null;
      let rank = f.rank;
      if (g.state === "set") {
        const record = map.get(f.id);
        if (!(record instanceof loroClasses.LoroMap) || record.get("text") !== f.text) return null;
        rank = record.get("rank");
      }
      if (typeof rank !== "number") return null;
      list.push({ id: f.id, change: f.change, text: f.text, rank, stale: f.stale === true });
    }
  }
  // As `resolveFile` orders them: gaps by position, fragments by rank.
  const gaps = [];
  for (const [at, fragments] of [...byAt].sort((a, b) => a[0] - b[0])) {
    if (fragments.length === 0) continue;
    fragments.sort(byRank);
    gaps.push({ id: `gap@${at}`, at, fragments, stale: fragments.some((f) => f.stale) });
  }
  const first = firstGapOffsets(gaps);
  const changes = [];
  for (const { state: _state, emptied: _emptied, ...c } of plan.changes.filter((x) => x.state !== "removed")) {
    const out = { ...c, stale: c.stale ?? false, staleStart: c.staleStart ?? false, staleEnd: c.staleEnd ?? false, hasCursor: c.hasCursor === true || c.to > c.from };
    if (out.to === out.from) {
      // A change with no span reads at its first gap, and with no fragments it is not read at all.
      if (!first.has(out.id)) continue;
      out.from = out.to = first.get(out.id);
    }
    changes.push(out);
  }
  changes.sort((a, b) => a.from - b.from || a.to - b.to || (a.id < b.id ? -1 : 1));
  // `resolveFile` moves a fragment found inside a span to the span's start.
  // The planner does not leave one there, so none is looked for: if there is
  // one, the plan is not understood.
  const spans = changes.filter((c) => c.to > c.from);
  let reach = -Infinity;
  let k = 0;
  for (const g of gaps) {
    while (k < spans.length && spans[k].from < g.at) reach = Math.max(reach, spans[k++].to);
    if (reach > g.at) return null;
  }
  return { changes, gaps, orphans: [] };
}

/**
 * Records edits that were already written into the file's `LoroText`.
 * `before` is the text before the batch and `preResolved` the file's state
 * before it. Does not commit. Returns the ids of the change records it wrote.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {string} before
 * @param {FileState} preResolved
 * @param {Edit[]} edits
 * @param {Me} me
 * @param {{ run?: string | null, now?: number }} [opts]
 * @returns {string[]}
 */
export function recordEdits(doc, fileId, before, preResolved, edits, me, { run = null, now = Date.now() } = {}) {
  if (!fileText(doc, fileId)) return [];
  const plan = planEdits(before, preResolved, edits, me, { run, now, mintId: () => crypto.randomUUID() });
  return writePlanned(doc, fileId, plan);
}

/**
 * Applies edits to a `LoroText` from the end of the text back, so each offset
 * is still valid when it is used. Each edit is delete, then insert.
 *
 * @param {import("loro-crdt").LoroText} text
 * @param {Edit[]} edits ascending, non-overlapping, in the text's current coordinates
 */
function spliceDescending(text, edits) {
  for (let i = edits.length - 1; i >= 0; i--) {
    const { from, to, insert } = edits[i];
    if (to > from) text.delete(from, to - from);
    if (insert) text.insert(from, insert);
  }
}

/**
 * Replaces several ranges of a file and records them as tracked changes in one
 * pass: the text is read and the records resolved once, the splices run from
 * the end back, and the records are planned together. Does not commit. Returns
 * the ids of the change records it wrote.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {Edit[]} edits { from, to, insert } in the file's current coordinates, ascending, non-overlapping
 * @param {Me} me
 * @param {{ run?: string | null, now?: number }} [opts]
 * @returns {string[]}
 */
export function trackedSplices(doc, fileId, edits, me, opts) {
  const text = fileText(doc, fileId);
  if (!text || edits.length === 0) return [];
  const before = text.toString();
  const pre = resolveFile(doc, fileId);
  spliceDescending(text, edits);
  return recordEdits(doc, fileId, before, pre, edits, me, opts);
}

/**
 * Replaces `[from, to)` with `insert` in a file and records it as a tracked
 * change. Does not commit. Returns the ids of the change records it wrote.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {number} from
 * @param {number} to
 * @param {string} insert
 * @param {Me} me
 * @param {{ run?: string | null, now?: number }} [opts]
 * @returns {string[]}
 */
export function trackedSplice(doc, fileId, from, to, insert, me, opts) {
  return trackedSplices(doc, fileId, [{ from, to, insert }], me, opts);
}

/**
 * Replaces several ranges of a file without tracking, keeping the records in
 * step in one pass: the text is read and the records resolved once, the splices
 * run from the end back, and the records are planned together. Does not commit.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @param {Edit[]} edits { from, to, insert } in the file's current coordinates, ascending, non-overlapping
 */
export function untrackedSplices(doc, fileId, edits) {
  const text = fileText(doc, fileId);
  if (!text) return;
  const before = text.toString();
  const pre = resolveFile(doc, fileId);
  spliceDescending(text, edits);
  if (pre.changes.length === 0 && pre.gaps.length === 0) return;
  const plan = planEdits(before, pre, edits, { who: "", author: "" }, { now: Date.now(), mintId: () => crypto.randomUUID(), untracked: true });
  writePlanned(doc, fileId, plan);
}

/**
 * Replaces `[from, to)` with `insert` without tracking, keeping the records in
 * step: pending spans shrink or split, collapsed gaps merge. Does not commit.
 */
export function untrackedSplice(doc, fileId, from, to, insert) {
  untrackedSplices(doc, fileId, [{ from, to, insert }]);
}

/**
 * One file's text with every pending suggestion undone: suggested insertions
 * left out, suggested deletions put back at their gaps. Null when the file
 * does not exist. This is the text sync sees.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 * @returns {string | null}
 */
export function unsuggestedText(doc, fileId) {
  const text = fileText(doc, fileId);
  if (!text) return null;
  const body = text.toString();
  const { changes, gaps } = resolveFile(doc, fileId);
  const spans = changes.filter((c) => c.to > c.from).sort((a, b) => a.from - b.from);
  const at = new Map(gaps.map((g) => [Math.min(g.at, body.length), g.fragments.map((f) => f.text).join("")]));
  let out = "";
  let skipUntil = 0;
  for (let i = 0; i <= body.length; i++) {
    out += at.get(i) ?? "";
    if (i === body.length) break;
    for (const c of spans) if (c.from <= i && i < c.to && c.to > skipUntil) skipUntil = c.to;
    if (i < skipUntil) continue;
    out += body[i];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Decisions

/**
 * Accepts a change: its fragments leave every gap, and its record is dropped.
 * The text stays. Returns false when the id is not a change record.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} id
 */
export function accept(doc, id) {
  const map = doc.getMap(CHANGES);
  const plain = /** @type {any} */ (map.get(id));
  if (plain !== undefined && !(plain instanceof loroClasses.LoroMap) && typeof plain.file === "string") convertLegacy(doc, plain.file, id);
  const value = map.get(id);
  if (!(value instanceof loroClasses.LoroMap) || !decidable(map, value)) return false;
  for (const [fid, fv] of [...map.entries()]) if (fv instanceof loroClasses.LoroMap && fv.get("kind") === "fragment" && fv.get("change") === id) map.delete(fid);
  map.delete(id);
  doc.commit();
  return true;
}

// A record a decision applies to: a change, or a fragment whose change is
// gone, which is read as a change of its own.
function decidable(map, value) {
  const kind = value.get("kind");
  if (kind === "change") return true;
  if (kind !== "fragment") return false;
  const parent = map.get(value.get("change"));
  return !(parent instanceof loroClasses.LoroMap && parent.get("kind") === "change");
}

/** Read the current file and author of a live review target, including a legacy row.
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} id
 */
export function reviewTarget(doc, id) {
  const map = doc.getMap(CHANGES);
  const value = map.get(id);
  let file;
  if (value instanceof loroClasses.LoroMap) {
    if (!decidable(map, value)) return null;
    file = value.get("file");
  } else {
    const record = /** @type {any} */ (value);
    if (typeof record?.deleted !== "string" || !(record.start instanceof Uint8Array)) return null;
    file = record.file;
  }
  if (typeof file !== "string") return null;
  const change = resolveFileCached(doc, file).changes.find((candidate) => candidate.id === id);
  return change ? { file, who: change.who } : null;
}

// Rejects one change without committing. See `reject`. With `restored`, each
// fragment whose text goes back into the document is pushed onto it as
// { file, fragment, at, text }, at being where the text now starts. With
// `edits`, each text edit is pushed onto it as { from, to, insert }, in the
// order the edits are made and in the coordinates of the text just before each.
function rejectOne(doc, id, restored = null, edits = null) {
  const map = doc.getMap(CHANGES);
  const plain = /** @type {any} */ (map.get(id));
  if (plain !== undefined && !(plain instanceof loroClasses.LoroMap) && typeof plain.file === "string") convertLegacy(doc, plain.file, id);
  const value = map.get(id);
  if (!(value instanceof loroClasses.LoroMap) || !decidable(map, value)) return false;
  const file = /** @type {string} */ (value.get("file"));
  const text = fileText(doc, file);
  if (text) {
    const { changes, gaps } = resolveFileCached(doc, file);
    const target = changes.find((c) => c.id === id);
    const span = target && target.to > target.from ? { from: target.from, to: target.to } : null;
    const groups = new Map();
    for (const g of gaps) {
      const attached = span && g.at >= span.from && g.at <= span.to;
      if (!attached && !g.fragments.some((f) => f.change === id)) continue;
      const at = attached ? span.from : g.at;
      if (!groups.has(at)) groups.set(at, []);
      groups.get(at).push(g);
    }
    const restore = (at) => {
      const first = restored ? restored.length : 0;
      let inserted = 0;
      const list = groups.get(at).sort((a, b) => a.at - b.at);
      // Gaps collapsing onto one point keep their order: later gaps rank above
      // earlier ones.
      let floor = -Infinity;
      const fragments = [];
      for (const g of list) {
        const ranks = g.fragments.map((f) => f.rank);
        const low = Math.min(...ranks);
        const shift = low <= floor ? floor - low + 1 : 0;
        for (const f of g.fragments) fragments.push({ ...f, rank: f.rank + shift });
        floor = Math.max(...ranks) + shift;
      }
      // Walk the fragments: my text comes back, and each run of others'
      // fragments is anchored on the restored character that follows it (or
      // keeps the anchor after the gap, which the restored text precedes).
      let pos = at;
      let pending = [];
      const flush = (anchor) => {
        if (pending.length === 0) return;
        const start = cursorAt(text, anchor, -1);
        if (start) for (const f of pending) writeFragment(doc, text, f.id, file, f, start.encode(), anchor, f.rank);
        pending = [];
      };
      for (const f of fragments) {
        if (f.change === id) {
          // Spans ending or starting here keep their bounds across the
          // restored text; a cursor left on a deleted character might not.
          const edges = resolveFile(doc, file).changes.filter((c) => c.id !== id && c.to > c.from && (c.to === pos || c.from === pos));
          if (restored) restored.push({ file, fragment: f.id, at: pos, text: f.text });
          text.insert(pos, f.text);
          if (Array.isArray(edits)) edits.push({ from: pos, to: pos, insert: f.text });
          for (const c of edges) writeChange(doc, text, file, c.to === pos ? c : { ...c, from: c.from + f.text.length, to: c.to + f.text.length });
          flush(pos);
          pos += f.text.length;
          inserted += f.text.length;
          map.delete(f.id);
        } else pending.push(f);
      }
      flush(pos);
      // Later calls insert below everything already put back, so the text put
      // back here moves those entries up by its length.
      if (restored) for (const r of restored.slice(0, first)) r.at += inserted;
    };
    const positions = [...groups.keys()].sort((a, b) => b - a);
    for (const at of positions) if (!span || at > span.to) restore(at);
    // Text put back ahead of the span sits after it, so it moves back by the
    // span's length once the span is gone.
    const early = restored?.length ?? 0;
    if (span) {
      text.delete(span.from, span.to - span.from);
      if (Array.isArray(edits)) edits.push({ from: span.from, to: span.to, insert: "" });
    }
    if (restored && span) for (const r of restored.slice(0, early)) r.at -= span.to - span.from;
    for (const at of positions) if (span && at <= span.to) restore(at);
  }
  for (const [fid, fv] of [...map.entries()]) if (fv instanceof loroClasses.LoroMap && fv.get("kind") === "fragment" && fv.get("change") === id) map.delete(fid);
  map.delete(id);
  return true;
}

/**
 * Rejects a change: puts the original text back, then drops the record.
 * Returns false when the id is not a change record. A fragment whose change is
 * gone is read as a change of its own, and is rejected the same way.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} id
 */
export function reject(doc, id) {
  if (!rejectOne(doc, id)) return false;
  doc.commit();
  return true;
}

/**
 * Rejects a change like `reject`, and lists the text it put back: each
 * fragment inserted, where it now starts and what it says. The comment anchors
 * that were in that text are re-pinned from this list (`restoreByFragments`).
 * `edits` are the text edits the rejection made, in the order it made them,
 * each in the coordinates of the text just before it. `composeEdits` in
 * ./anchors.js turns them into one planner operation.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} id
 * @returns {{ ok: boolean, restored: { file: string, fragment: string, at: number, text: string }[], edits: { from: number, to: number, insert: string }[] }}
 */
export function rejectRestoring(doc, id) {
  const restored = [];
  const edits = [];
  if (!rejectOne(doc, id, restored, edits)) return { ok: false, restored: [], edits: [] };
  doc.commit();
  return { ok: true, restored, edits };
}

/**
 * Rejects several changes in one commit, in any order. Returns the number
 * rejected.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string[]} ids
 * @returns {number}
 */
export function rejectMany(doc, ids) {
  let count = 0;
  for (const id of new Set(ids)) if (rejectOne(doc, id)) count += 1;
  if (count > 0) doc.commit();
  return count;
}

/**
 * Drops the records of files that are gone, empty records that have stayed
 * empty a while, and legacy records with nothing left to show. Re-anchors stale
 * cursors that have stayed stale a while. A fragment whose change is gone is
 * read as a change of its own (see `resolveFile`), so prune keeps it. Does not
 * commit. Returns the number of records deleted.
 *
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {number} [now] the clock in milliseconds; tests pass a later time
 * @returns {number}
 */
export function prune(doc, now = Date.now()) {
  const map = doc.getMap(CHANGES);
  const clock = doc.opCount();
  let count = 0;
  const files = new Set();
  for (const [, v] of map.entries()) { const file = v instanceof loroClasses.LoroMap ? v.get("file") : /** @type {any} */ (v)?.file; if (typeof file === "string") files.add(file); }
  // Resolving a stale cursor commits whatever is pending, so every file is
  // resolved before the first write: the caller commits what prune wrote, once,
  // under its own origin.
  const resolved = [];
  for (const file of files) {
    const text = fileText(doc, file);
    if (!text) { resolved.push({ file, text: null, changes: [], gaps: [] }); continue; }
    const { changes, gaps } = resolveFile(doc, file);
    resolved.push({ file, text, changes, gaps });
  }
  for (const { file, text, changes, gaps } of resolved) {
    if (!text) {
      for (const [id, v] of [...map.entries()]) { if (v instanceof loroClasses.LoroMap && v.get("file") === file) { map.delete(id); count += 1; } }
      continue;
    }
    const liveIds = new Set(changes.map((c) => c.id));
    for (const g of gaps) for (const f of g.fragments) liveIds.add(f.id);
    // An empty record is dropped only once it has rested empty for a while: its
    // author may still be extending it in a session that has not synced yet.
    // The rest starts when a prune first sees it empty (`emptied`), not at its
    // last edit, so an old insertion deleted a moment ago still gets its grace.
    // A record found live again loses the mark.
    for (const [id, v] of [...map.entries()]) {
      if (!(v instanceof loroClasses.LoroMap) || v.get("file") !== file) continue;
      const emptiedAt = v.get("emptied");
      if (liveIds.has(id)) { if (emptiedAt !== undefined) v.delete("emptied"); continue; }
      if (typeof emptiedAt !== "number") { v.set("emptied", now); continue; }
      if (emptiedAt < now - SETTLE_MS) { map.delete(id); count += 1; }
    }
    // A legacy record with nothing left to show is dropped too.
    for (const [id, v] of legacyRecords(doc, file)) if (!liveIds.has(id) && !v.points?.length) { map.delete(id); count += 1; }
    // A stale cursor is healed only once a prune has seen it stale for a
    // while, counted from that first sight (`stale`), not from the record's
    // last edit: the author may be moving that very end of the span in a
    // session that has not synced yet, and the heal would race it. A cursor
    // found live again loses the mark.
    const staleSettled = (id) => {
      const v = map.get(id);
      if (!(v instanceof loroClasses.LoroMap)) return true;
      const since = v.get("stale");
      if (typeof since !== "number") { v.set("stale", now); return false; }
      return since < now - SETTLE_MS;
    };
    const unmark = (id) => { const v = map.get(id); if (v instanceof loroClasses.LoroMap && v.get("stale") !== undefined) v.delete("stale"); };
    for (const g of gaps) {
      if (!g.stale) { for (const f of g.fragments) unmark(f.id); continue; }
      if (g.fragments.map((f) => staleSettled(f.id)).every(Boolean) && writeGap(doc, text, file, g.at, g.fragments, new Map(), true)) for (const f of g.fragments) unmark(f.id);
    }
    for (const c of changes) {
      if (c.orphan) continue;
      if (!c.stale) { unmark(c.id); continue; }
      if (c.to > c.from) {
        if (staleSettled(c.id) && writeChange(doc, text, file, c, true)) unmark(c.id);
        continue;
      }
      // A change whose span is gone but which still owns fragments has no live
      // text to re-anchor to, and its cursors would stay stale for good, each
      // read replaying history for them. Without cursors it reads at its first
      // gap (`resolveFile`), which is where it is shown anyway.
      if (c.hasCursor && staleSettled(c.id)) {
        const v = map.get(c.id);
        if (v instanceof loroClasses.LoroMap) { v.delete("start"); v.delete("end"); unmark(c.id); }
      }
    }
  }
  // A prune that wrote moved the version, and what it wrote can move what
  // resolves, so the cache tags already stop matching; dropping them frees the
  // old states. A prune that wrote nothing leaves them valid.
  if (doc.opCount() !== clock) resolvedCache.delete(doc);
  return count;
}
