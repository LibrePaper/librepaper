import { LoroText } from "loro-crdt";
import { ANCHORS_ORIGIN, planCommentAnchorFollowing } from "./anchors.js";
import { CHANGES, adoptResolved, planEditBatches, plannedWrite, resolveFileCached, shiftResolved, writePlanned, writtenState } from "./track-changes.js";

/** @typedef {import("loro-crdt").LoroDoc} LoroDoc */
/** @typedef {{doc: LoroDoc, fileId: string, path: string, containerId: string}} EditFile */
/** @typedef {{file: EditFile, revision: number, source: string}} EditSnapshot */
/** @typedef {{from: number, to: number, insert: string, expected: string}} SourceEdit */
/** @typedef {{file: EditFile, baseRevision: number, baseSource: string, source: string, changes: SourceEdit[]}} EditPlan */
/** @typedef {{edits: Omit<SourceEdit, 'expected'>[] | null, before?: () => string}} BoundBatch */
/** @typedef {{id: string, text: string, at: number}} CreatedFragment */
/** @typedef {Pick<ReturnType<typeof resolveFileCached>, 'changes' | 'gaps'> & {orphans?: ReturnType<typeof resolveFileCached>['orphans']}} ReviewSnapshot */

/** Find the live text binding at a project file ID.
 * @param {LoroDoc | null | undefined} doc
 * @param {string} fileId
 */
export function editTextOf(doc, fileId) {
  const value = doc?.getMap("files").get(fileId);
  return value instanceof LoroText ? value : null;
}

/** Read the current Loro text at the location and revision supplied by the session adapter.
 * @param {LoroDoc} doc
 * @param {string} fileId
 * @param {string} path
 * @param {number | ((containerId: string) => number)} revisionAt
 * @returns {EditSnapshot | null}
 */
export function readEditSnapshot(doc, fileId, path, revisionAt) {
  return readEditBinding(doc, fileId, path, revisionAt)?.snapshot ?? null;
}

/** Read a trusted snapshot and its binding together for DocumentSession.
 * @param {LoroDoc} doc
 * @param {string} fileId
 * @param {string} path
 * @param {number | ((containerId: string) => number)} revisionAt
 * @returns {{snapshot: EditSnapshot, text: LoroText} | null}
 */
export function readEditBinding(doc, fileId, path, revisionAt) {
  if (!doc || !fileId || !path) return null;
  const text = editTextOf(doc, fileId);
  if (!text) return null;
  const revision = typeof revisionAt === "function" ? revisionAt(text.id) : revisionAt;
  if (!Number.isInteger(revision) || revision < 0) return null;
  return { snapshot: { file: { doc, fileId, path, containerId: text.id }, revision, source: text.toString() }, text };
}

function sameFile(a, b) {
  return a?.doc === b.doc && a.fileId === b.fileId && a.path === b.path && a.containerId === b.containerId;
}

export function splitsPair(source, offset) {
  const before = source.charCodeAt(offset - 1), after = source.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function validSelection(selection, source) {
  return [selection.anchor, selection.head].every(offset => Number.isInteger(offset) &&
    offset >= 0 && offset <= source.length && !splitsPair(source, offset));
}

/** @param {string} base @param {SourceEdit[]} edits */
function compileSourceEdits(base, edits) {
  if (!Array.isArray(edits)) return null;
  const changes = [...edits];
  if (changes.some(change => !change || !Number.isInteger(change.from) || !Number.isInteger(change.to))) return null;
  changes.sort((a, b) => a.from - b.from);
  const parts = [];
  let end = 0;
  for (const { from, to, insert, expected } of changes) {
    if (from < end || to < from || to > base.length ||
        typeof insert !== "string" || /[\r\ud800-\udfff]/u.test(insert) || splitsPair(base, from) || splitsPair(base, to) ||
        base.slice(from, to) !== expected) return null;
    parts.push(base.slice(end, from), insert);
    end = to;
  }
  parts.push(base.slice(end));
  return { changes, source: parts.join("") };
}

/** Plan exact source edits against a captured snapshot without normalizing the inserts.
 * @param {EditSnapshot | null} snapshot
 * @param {SourceEdit[]} edits
 * @returns {EditPlan | null}
 */
export function planSourceEdits(snapshot, edits) {
  if (!snapshot?.file || typeof snapshot.source !== "string" ||
      !Number.isInteger(snapshot.revision) || snapshot.revision < 0) return null;
  const result = compileSourceEdits(snapshot.source, edits);
  return result && { file: snapshot.file, baseRevision: snapshot.revision, baseSource: snapshot.source, ...result };
}

/** Validate a plan against one authoritative snapshot without writing to it or rebasing.
 * @param {EditPlan | null} plan
 * @param {EditSnapshot | null} live
 * @returns {SourceEdit[] | null} Edits in ascending source order, or null on rejection.
 */
export function validateEditPlan(plan, live) {
  if (!plan?.file || !live || !sameFile(plan.file, live.file) ||
      plan.baseRevision !== live.revision || typeof plan.baseSource !== "string" ||
      plan.baseSource !== live.source || typeof plan.source !== "string") return null;
  const result = compileSourceEdits(live.source, plan.changes);
  return result?.source === plan.source ? result.changes : null;
}

/** @param {EditPlan} plan @param {EditSnapshot | null} result */
export function acknowledgeEditPlan(plan, result) {
  return result && sameFile(plan.file, result.file) && result.source === plan.source &&
    Number.isInteger(result.revision) && result.revision >= plan.baseRevision &&
    (plan.source === plan.baseSource || result.revision > plan.baseRevision) ? result : null;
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

/** @typedef {Omit<SourceEdit, "expected">[]} TextEdits */
/** @typedef {ReturnType<typeof import("./edit-history.js").createEditHistory>} EditHistory */
/** @typedef {{beforeLocalEdit?: () => void, afterLocalEdit?: () => void, runVisualEdit?: <T>(isolate: boolean, write: () => T) => T}} LocalEditHistory */
/** @typedef {{readSnapshot: (fileId: string) => EditSnapshot | null, readBinding?: (fileId: string) => ReturnType<typeof readEditBinding>, anchors?: import('./anchors.js').AnchorIndex, anchorMemory?: import('./anchors.js').MoveMemory, tracked?: boolean, me?: {who: string, author: string}, selection?: {anchor: number, head: number}, schedulePrune?: () => void, deferAnchors?: (write: () => void) => void, history?: LocalEditHistory, visualUndo?: {isolate: boolean}}} SubmitOptions */
/** @typedef {Omit<SubmitOptions, "history" | "visualUndo"> & {history?: Pick<EditHistory, "runBatch"> & Omit<LocalEditHistory, "runVisualEdit">}} BatchOptions */
/** @typedef {{plan: EditPlan, live: EditSnapshot, text: import('loro-crdt').LoroText, edits: TextEdits, hasChanges: boolean}} PreparedEdit */

/** @param {string} fileId @param {Pick<SubmitOptions, "readSnapshot" | "readBinding">} reader */
function currentBinding(fileId, { readSnapshot, readBinding }) {
  if (readBinding) return readBinding(fileId);
  const snapshot = readSnapshot(fileId);
  if (!snapshot) return null;
  const { doc, containerId } = snapshot.file;
  const text = editTextOf(doc, fileId);
  if (!text || text.id !== containerId || text.toString() !== snapshot.source) return null;
  return { snapshot, text };
}

/** @param {EditPlan} plan @param {Pick<SubmitOptions, "readSnapshot" | "readBinding">} reader @returns {PreparedEdit | null} */
function prepareEdit(plan, reader) {
  const binding = plan?.file && currentBinding(plan.file.fileId, reader);
  if (!binding) return null;
  const { snapshot: live, text } = binding;
  const changes = validateEditPlan(plan, live);
  if (!changes) return null;
  return { plan, live, text, edits: coalesceEdits(changes), hasChanges: changes.length > 0 };
}

/** @param {SubmitOptions | BatchOptions} options */
function missingEditState({ tracked, me, anchors, anchorMemory }) {
  if (tracked && (typeof me?.who !== "string" || typeof me?.author !== "string")) return "missing-author";
  if (Boolean(anchors) !== Boolean(anchorMemory)) return "missing-anchor-state";
  return null;
}

/** Apply ascending splices in the coordinates before this edit batch.
 * @param {import("loro-crdt").LoroText} text
 * @param {TextEdits} edits
 * @param {() => void} [markWritten]
 */
export function applyTextSplices(text, edits, markWritten) {
  let shift = 0;
  for (const { from, to, insert } of edits) {
    const removed = to - from;
    if (removed) {
      text.delete(from + shift, removed);
      markWritten?.();
    }
    if (insert) {
      text.insert(from + shift, insert);
      markWritten?.();
    }
    shift += insert.length - removed;
  }
}

/** @param {PreparedEdit} prepared @param {SubmitOptions | BatchOptions} options @param {boolean} commitTogether @param {() => void} markWritten @returns {(() => void) | undefined} */
function writeEdit({ live, text, edits }, { anchors, anchorMemory, tracked = false, me, schedulePrune, history }, commitTogether, markWritten) {
  const { doc, fileId } = live.file;
  const snapshot = captureBoundTracking(doc, fileId);
  if (anchors && anchors.get(fileId).text !== live.source) anchors.load(fileId);
  if (commitTogether) {
    applyTextSplices(text, edits, markWritten);
  } else {
    history?.beforeLocalEdit?.();
    try {
      applyTextSplices(text, edits, markWritten);
      doc.commit();
    } finally {
      history?.afterLocalEdit?.();
    }
  }
  const batches = [{ before: () => live.source, edits }];
  const createdFragments = commitBoundTracking({ doc, fileId, snapshot, readBatches: () => batches, tracked, me: me ?? { who: "", author: "" }, schedulePrune });
  if (anchors) return () => commitBoundAnchors({ doc, fileId, anchors, anchorMemory, batches, createdFragments });
}

/** @param {PreparedEdit} prepared @param {Pick<SubmitOptions, "readSnapshot" | "readBinding">} reader */
function acknowledgePrepared({ plan }, reader) {
  const binding = currentBinding(plan.file.fileId, reader);
  return acknowledgeEditPlan(plan, binding?.snapshot ?? null);
}

/** @param {EditPlan} plan @param {SubmitOptions} options */
export function submitEditTransaction(plan, options) {
  return submitEdits([plan], options);
}

/** Commit the offscreen text and review changes together, before following anchors.
 * @param {EditPlan} plan @param {Omit<SubmitOptions, "history" | "visualUndo">} options
 */
export function submitOffscreenEdit(plan, options) {
  return submitEdits([plan], options, "offscreen");
}

/** Validate the entire batch before any write. The optional selection belongs
 * to the first plan. All writes share one explicit Loro undo group.
 * @param {EditPlan[]} plans
 * @param {BatchOptions} options
 */
export function submitEditBatch(plans, options) {
  return submitEdits(plans, options, "batch");
}

/** @param {EditPlan[]} plans @param {Omit<SubmitOptions, "history"> & {history?: SubmitOptions["history"] & Partial<NonNullable<BatchOptions["history"]>>}} options
 * @param {"single" | "offscreen" | "batch"} [mode]
 */
function submitEdits(plans, options, mode = "single") {
  const { selection } = options;
  const batch = mode === "batch";
  if (!Array.isArray(plans)) return { accepted: false, reason: "stale-or-invalid-plan" };
  const prepared = [];
  const files = new Set();
  for (const plan of plans) {
    const edit = prepareEdit(plan, options);
    if (!edit || files.has(edit.live.file.fileId) ||
        (prepared.length && prepared[0].live.file.doc !== edit.live.file.doc)) {
      return { accepted: false, reason: "stale-or-invalid-plan" };
    }
    files.add(edit.live.file.fileId);
    prepared.push(edit);
  }
  if (selection != null && (!prepared.length || !validSelection(selection, prepared[0].plan.source))) {
    return { accepted: false, reason: "invalid-selection" };
  }
  if (prepared.some(edit => edit.hasChanges)) {
    const reason = missingEditState(options);
    if (reason) return { accepted: false, reason };
  }
  const writes = prepared.filter(edit => edit.edits.length);
  if (!writes.length) return { accepted: true, snapshots: prepared.map(edit => edit.live), selection };
  const runBatch = batch ? options.history?.runBatch : undefined;
  if (batch && !runBatch) return { accepted: false, reason: "missing-history" };

  let committed = false;
  try {
    const anchorWrites = [];
    const write = () => {
      for (const edit of writes) {
        const writeAnchors = writeEdit(edit, options, mode === "offscreen", () => { committed = true; });
        if (writeAnchors) anchorWrites.push(writeAnchors);
      }
    };
    if (runBatch) runBatch(write);
    else if (options.visualUndo && options.history?.runVisualEdit) {
      options.history.runVisualEdit(options.visualUndo.isolate, write);
    } else write();
    // Anchor commits use an excluded origin, which can split an open undo group.
    for (const writeAnchors of anchorWrites) {
      if (options.deferAnchors) options.deferAnchors(writeAnchors);
      else writeAnchors();
    }
    const snapshots = [];
    for (const edit of prepared) {
      const snapshot = acknowledgePrepared(edit, options);
      if (!snapshot) return { accepted: false, reason: "result-mismatch", committed };
      snapshots.push(snapshot);
    }
    return { accepted: true, snapshots, selection };
  } catch (error) {
    if (!batch) throw error;
    console.error("Failed to submit edit batch", error);
    return { accepted: false, reason: "write-failed", committed };
  }
}
