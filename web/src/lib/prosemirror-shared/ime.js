import { createCompositionBuffer, rebaseCompositionChanges, mapCompositionPosition } from "./composition.js";

// Accepted plans prove that every provisional mutation lies within these base bounds.
function boundedChange(before, after, bounds) {
  if (!bounds) return [];
  const { from, to } = bounds, expected = before.slice(from, to);
  const insert = after.slice(from, to + after.length - before.length);
  return expected === insert ? [] : [{ from, to, expected, insert }];
}

function acknowledges(result, source) {
  return result === true || (result != null && typeof result === "object" &&
    result.source === source && Number.isInteger(result.revision));
}

/** Keep provisional visual text private until the browser finishes composition. */
export function createImeHost({ source, format, editor, accept, reject, mapSelection }) {
  const buffer = createCompositionBuffer();
  let authoritative = source, timer = null, stopped = false, pendingReview, origin = null, bounds = null, provisional = [];
  let initialSelection = null, acceptingSelection;
  const reconcile = (next, selection, preserveMarks = false) => {
    editor().setSource(next, format, selection ?? 0, null, preserveMarks);
    if (pendingReview !== undefined) {
      if (pendingReview.source === next) editor().setReview(pendingReview.data);
      pendingReview = undefined;
    }
  };
  const finish = (publish = true) => {
    if (timer != null) { clearTimeout(timer); timer = null; }
    const session = buffer.finish();
    if (!session) return;
    const changes = provisional, selection = editor().getSourceSelection();
    const beforeSelection = initialSelection;
    provisional = []; bounds = null; origin = null; initialSelection = null;
    let rebased = rebaseCompositionChanges(changes, session.mappings, session.latestSource, session.source);
    const styled = rebased && changes.length === 1 ? session.state?.(changes[0], session.latestSource, session.mappings) : null;
    if (styled) rebased = styled;
    let accepted = changes.length === 0;
    if (changes.length && rebased && publish) {
      try {
        acceptingSelection = beforeSelection;
        for (const mapping of session.mappings) {
          acceptingSelection = mapSelection(session.source, session.latestSource, acceptingSelection, mapping);
        }
        const result = accept({ ...rebased, baseSource: session.latestSource, isolateUndo: true });
        accepted = acknowledges(result, rebased.source);
      } catch { accepted = false; }
      finally { acceptingSelection = undefined; }
    }
    if (accepted) {
      authoritative = changes.length ? rebased.source : session.latestSource;
      const empty = selection?.anchor === selection?.head, forward = selection?.anchor <= selection?.head;
      const caret = styled?.caret;
      const mapped = caret != null ? { anchor: caret, head: caret } : selection && { anchor: mapCompositionPosition(selection.anchor, changes, session.mappings, rebased?.changes || [], empty || !forward ? 1 : -1),
        head: mapCompositionPosition(selection.head, changes, session.mappings, rebased?.changes || [], empty || forward ? 1 : -1) };
      if (!stopped) reconcile(authoritative, mapped && Number.isInteger(mapped.anchor) && Number.isInteger(mapped.head) ? mapped : null);
      return;
    }
    authoritative = session.latestSource;
    const change = changes[0];
    let anchor = authoritative !== session.source && !session.mappings.length ? null : { anchor: change.from, head: change.to };
    for (const mapping of session.mappings) anchor = mapSelection(session.source, authoritative, anchor, mapping);
    if (anchor && (!Number.isInteger(anchor.anchor) || !Number.isInteger(anchor.head) ||
        Math.min(anchor.anchor, anchor.head) < 0 || Math.max(anchor.anchor, anchor.head) > authoritative.length)) anchor = null;
    if (anchor) anchor = { anchor: anchor.anchor, head: anchor.anchor };
    const record = { engine: "v2", kind: "composition", source: change.insert, from: anchor?.anchor ?? null,
      to: anchor?.head ?? null, reason: "composition-conflict", baseSource: authoritative };
    if (!stopped) reconcile(authoritative, anchor);
    reject?.(record, record.reason);
  };
  const begin = () => {
    if (buffer.active) finish();
    // The compiler host applies ordinary edits directly between sessions.
    origin = authoritative = editor().getSource();
    initialSelection = editor().getSourceSelection();
    bounds = null;
    provisional = [];
    buffer.begin(authoritative, editor().captureTypingStyle());
  };
  const end = () => { if (timer != null) clearTimeout(timer); timer = setTimeout(() => { timer = null; finish(); }, 0); };
  return {
    get active() { return buffer.active; },
    getSource: () => authoritative,
    getSourceSelection: () => acceptingSelection !== undefined ? acceptingSelection : buffer.active ? null : editor().getSourceSelection(),
    change(plan) {
      if (buffer.active) {
        if (plan.baseSource !== editor().getSource()) return false;
        for (const change of plan.changes) {
          const from = mapCompositionPosition(change.from, provisional, [], [], -1), to = mapCompositionPosition(change.to, provisional, [], [], 1);
          bounds = bounds ? { from: Math.min(bounds.from, from), to: Math.max(bounds.to, to) } : { from, to };
        }
        provisional = boundedChange(origin, plan.source, bounds);
        return true;
      }
      if (plan.baseSource !== authoritative) return false;
      const result = accept(plan);
      if (!acknowledges(result, plan.source)) return false;
      authoritative = plan.source;
      return result;
    },
    sync(next, changes) {
      authoritative = next;
      if (buffer.deferSource(next, changes)) return;
      reconcile(next, mapSelection(editor().getSource(), next, editor().getSourceSelection(), changes), true);
    },
    setReview(next) { if (buffer.active) pendingReview = { source: authoritative, data: next }; else editor().setReview(next); },
    attach(host) {
      host.addEventListener("compositionstart", begin, true);
      host.addEventListener("compositionend", end, true);
      return () => {
        stopped = true;
        host.removeEventListener("compositionstart", begin, true);
        host.removeEventListener("compositionend", end, true);
        finish(false);
      };
    },
  };
}
