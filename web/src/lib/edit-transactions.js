import { ANCHORS_ORIGIN } from "./anchors.js";
import { planCommentAnchorFollowing } from "./comment-anchor-following.js";
import { CHANGES, adoptResolved, planEditBatches, plannedWrite, resolveFileCached, shiftResolved, writePlanned, writtenState } from "./track-changes.js";

/** @typedef {import("loro-crdt").LoroDoc} LoroDoc */
/** @typedef {{doc: LoroDoc, fileId: string, path: string, containerId: string}} EditFile */
/** @typedef {{file: EditFile, revision: number, source: string}} EditSnapshot */
/** @typedef {{from: number, to: number, insert: string, expected: string}} SourceEdit */
/** @typedef {{file: EditFile, baseRevision: number, baseSource: string, source: string, changes: SourceEdit[]}} EditPlan */
/** @typedef {{edits: Omit<SourceEdit, 'expected'>[] | null, before?: () => string}} BoundBatch */
/** @typedef {{id: string, text: string, at: number}} CreatedFragment */
/** @typedef {Pick<ReturnType<typeof resolveFileCached>, 'changes' | 'gaps'> & {orphans?: ReturnType<typeof resolveFileCached>['orphans']}} ReviewSnapshot */

function liveText(doc, fileId) {
  const value = doc.getMap("files").get(fileId);
  return value?.kind?.() === "Text" ? /** @type {import('loro-crdt').LoroText} */ (value) : null;
}

/** Read the current Loro text at the location and revision supplied by the session adapter.
 * @param {LoroDoc} doc
 * @returns {EditSnapshot | null}
 */
export function readEditSnapshot(doc, fileId, path, revision) {
  if (!doc || !fileId || !path || !Number.isInteger(revision) || revision < 0) return null;
  const text = liveText(doc, fileId);
  return text && { file: { doc, fileId, path, containerId: text.id }, revision, source: text.toString() };
}

function sameFile(a, b) {
  return a?.doc === b.doc && a.fileId === b.fileId && a.path === b.path && a.containerId === b.containerId;
}

function splitsPair(source, offset) {
  const before = source.charCodeAt(offset - 1), after = source.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function validSelection(selection, source) {
  return [selection.anchor, selection.head].every(offset => Number.isInteger(offset) &&
    offset >= 0 && offset <= source.length && !splitsPair(source, offset));
}

/** Validate a plan against one authoritative snapshot without writing to it or rebasing.
 * @param {EditPlan | null} plan
 * @param {EditSnapshot | null} live
 * @returns {SourceEdit[] | null} Edits in ascending source order, or null on rejection.
 */
export function validateEditPlan(plan, live) {
  if (!plan?.file || !live || !sameFile(plan.file, live.file) ||
      plan.baseRevision !== live.revision || typeof plan.baseSource !== "string" || plan.baseSource !== live.source ||
      typeof plan.source !== "string" || !Array.isArray(plan.changes)) return null;
  const changes = [...plan.changes];
  if (changes.some(change => !change || !Number.isInteger(change.from) || !Number.isInteger(change.to))) return null;
  changes.sort((a, b) => a.from - b.from);
  const base = live.source;
  let end = 0;
  for (const { from, to, insert, expected } of changes) {
    if (from < end || to < from || to > base.length ||
        typeof insert !== "string" || /[\r\ud800-\udfff]/u.test(insert) || splitsPair(base, from) || splitsPair(base, to) ||
        base.slice(from, to) !== expected) return null;
    end = to;
  }
  let result = base;
  for (let i = changes.length - 1; i >= 0; i--) {
    const { from, to, insert } = changes[i];
    result = result.slice(0, from) + insert + result.slice(to);
  }
  return result === plan.source ? changes : null;
}

/** @param {EditPlan} plan @param {EditSnapshot | null} result */
export function acknowledgeEditPlan(plan, result) {
  return result && sameFile(plan.file, result.file) && result.source === plan.source &&
    Number.isInteger(result.revision) && result.revision >= plan.baseRevision &&
    (plan.source === plan.baseSource || result.revision > plan.baseRevision) ? result : null;
}

/** Keep the boundary after an isolated edit, even when the following edit is ordinary typing. */
export function createEditTransactionGroups() {
  let isolatedManager = null;
  return {
    isolateNext(manager) { isolatedManager = manager; },
    run(currentManager, isolateUndo, write) {
      const manager = isolateUndo || currentManager === isolatedManager ? currentManager : null;
      manager?.groupStart();
      try { write(); } finally { manager?.groupEnd(); }
      isolatedManager = isolateUndo ? currentManager : null;
    },
  };
}

/** Capture review coordinates while the text is still in the pre-edit state.
 * @param {LoroDoc} doc
 * @returns {ReviewSnapshot}
 */
export function captureBoundTracking(doc, fileId) {
  return doc.getMap(CHANGES).size ? resolveFileCached(doc, fileId) : { changes: [], gaps: [] };
}

/** Run after the text writer, in its undo step. The binding adapter only calls
 * for document-changing local edits. A null edit batch represents a host echo
 * or import in a mixed update, which disables the shift-only fast path.
 * @param {{doc: LoroDoc, fileId: string, snapshot: ReviewSnapshot, readBatches: () => BoundBatch[], tracked: boolean, me: {who: string, author: string}, schedulePrune?: () => void}} options
 * @returns {CreatedFragment[]}
 */
export function commitBoundTracking({ doc, fileId, snapshot, readBatches, tracked, me, schedulePrune }) {
  const hasRecords = snapshot.changes.length || snapshot.gaps.length;
  let created = [];
  if (tracked || hasRecords) {
    const batches = readBatches();
    const local = batches.filter(batch => batch.edits !== null);
    if (!local.length) return created;
    let shifted = null;
    if (!tracked && local.length === batches.length) {
      shifted = snapshot;
      for (const { edits } of local) {
        shifted = shiftResolved(shifted, edits);
        if (!shifted) break;
      }
      if (shifted) adoptResolved(doc, fileId, shifted);
    }
    if (!shifted) {
      const plannedBatches = planEditBatches(snapshot, local.map(({ before, edits }) => ({ before: before(), edits })), me, {
        run: null, untracked: !tracked, now: Date.now(), mintId: () => crypto.randomUUID(),
      });
      if (plannedBatches.touched.size) {
        const planned = plannedWrite(snapshot, plannedBatches.state, plannedBatches.touched);
        const written = writePlanned(doc, fileId, planned);
        const adopted = writtenState(doc, planned, written, snapshot, plannedBatches.batchEdits);
        if (adopted) adoptResolved(doc, fileId, adopted);
        const known = new Set(snapshot.gaps.flatMap(gap => gap.fragments.map(fragment => fragment.id)));
        created = (adopted ?? resolveFileCached(doc, fileId)).gaps.flatMap(gap => gap.fragments
          .filter(fragment => !known.has(fragment.id))
          .map(({ id, text }) => ({ id, text, at: gap.at })));
      }
    }
  }
  if (doc.getMap(CHANGES).size) schedulePrune?.();
  doc.commit();
  return created;
}

/** Record anchors against the final text after tracking produced deletion fragments.
 * @param {{doc: LoroDoc, fileId: string, anchors: import('./anchors.js').AnchorIndex, anchorMemory: import('./anchors.js').MoveMemory, batches: BoundBatch[], createdFragments: CreatedFragment[]}} options
 */
export function commitBoundAnchors({ doc, fileId, anchors, anchorMemory, batches, createdFragments }) {
  const local = batches.filter(batch => batch.edits !== null);
  const plan = planCommentAnchorFollowing(local, () => local[0].before(), () => createdFragments);
  if (!plan) return;
  anchors.record([{ fileId, ...plan }], anchorMemory);
  doc.commit({ origin: ANCHORS_ORIGIN });
}

// CodeMirror's iterChanges gives the binding one splice for contiguous ranges.
// Tracking and anchor following must see the same replacement in a headless edit.
function coalesceEdits(changes) {
  const edits = [];
  for (const { from, to, insert } of changes) {
    if (from === to && !insert) continue;
    const previous = edits.at(-1);
    if (previous?.to === from) {
      previous.to = to;
      previous.insert += insert;
    } else {
      edits.push({ from, to, insert });
    }
  }
  return edits;
}

/** Submit a synchronous edit to a Loro document without a mounted editor. The
 * adapter owns the live file lookup, source revision and capability gate.
 * A committed mismatch requires reconciliation before another submission.
 * @param {EditPlan} plan
 * @param {{readSnapshot: (fileId: string) => EditSnapshot | null, anchors?: import('./anchors.js').AnchorIndex, anchorMemory?: import('./anchors.js').MoveMemory, tracked?: boolean, me?: {who: string, author: string}, origin?: string, selection?: {anchor: number, head: number}, schedulePrune?: () => void}} options
 */
export function submitEditTransaction(plan, { readSnapshot, anchors, anchorMemory, tracked = false, me, origin, selection, schedulePrune }) {
  const live = plan?.file && readSnapshot(plan.file.fileId);
  const changes = validateEditPlan(plan, live);
  if (!changes) return { accepted: false, reason: "stale-or-invalid-plan" };
  if (selection != null && !validSelection(selection, plan.source)) return { accepted: false, reason: "invalid-selection" };
  const { doc, fileId, containerId } = live.file;
  const text = liveText(doc, fileId);
  if (!text || text.id !== containerId || text.toString() !== live.source) return { accepted: false, reason: "stale-or-invalid-plan" };
  if (!changes.length) return { accepted: true, snapshots: [live], selection };
  if (tracked && (typeof me?.who !== "string" || typeof me?.author !== "string")) return { accepted: false, reason: "missing-author" };
  if (Boolean(anchors) !== Boolean(anchorMemory)) return { accepted: false, reason: "missing-anchor-state" };
  const edits = coalesceEdits(changes);
  if (!edits.length) return { accepted: true, snapshots: [live], selection };

  const snapshot = captureBoundTracking(doc, fileId);
  if (anchors && anchors.get(fileId).text !== live.source) anchors.load(fileId);
  let shift = 0;
  for (const { from, to, insert } of edits) {
    const removed = to - from;
    if (removed) text.delete(from + shift, removed);
    if (insert) text.insert(from + shift, insert);
    shift += insert.length - removed;
  }
  doc.commit(origin === undefined ? undefined : { origin });
  const batches = [{ before: () => live.source, edits }];
  const createdFragments = commitBoundTracking({ doc, fileId, snapshot, readBatches: () => batches, tracked, me: me ?? { who: "", author: "" }, schedulePrune });
  if (anchors) commitBoundAnchors({ doc, fileId, anchors, anchorMemory, batches, createdFragments });
  const result = acknowledgeEditPlan(plan, readSnapshot(fileId));
  if (!result || text.toString() !== result.source) return { accepted: false, reason: "result-mismatch", committed: true };
  return { accepted: true, snapshots: [result], selection };
}
