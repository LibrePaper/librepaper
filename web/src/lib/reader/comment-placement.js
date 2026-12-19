import { aboutWholeDocument, anchorAll, placeSources } from "../anchor.js";
import { shownByStatus } from "../comment-status.js";
import { orphanState } from "../orphan.js";
import { perfEnd, perfStart } from "../perf-marks.js";
import { formatOf } from "../formats.js";
import { documentRangeFor } from "../sync.js";

export function sourceCommentMarks(comments, session, commentStatus, selectedAnnotation) {
  const list = [];
  const ids = new Map();
  for (const comment of comments) {
    if (!shownByStatus(comment, commentStatus, selectedAnnotation)) continue;
    if (comment.sourceStart == null || comment.sourceEnd == null || !comment.sourcePath) continue;
    if (!ids.has(comment.sourcePath)) ids.set(comment.sourcePath, session.idOf(comment.sourcePath));
    const file = ids.get(comment.sourcePath);
    if (!file) continue;
    list.push({
      id: String(comment.id),
      file,
      from: comment.sourceStart,
      to: comment.sourceEnd,
      highlight: comment.motivation === "highlighting",
      color: comment.color || null,
      selected: String(comment.id) === String(selectedAnnotation),
    });
  }
  return list;
}

// Source resolution determines whether the passage survived. Rendered
// matching only locates its display mark; for readers, whose source state
// is private, the published page is the only available display answer.
function applyAnchorFlags(comment) {
  const { orphaned, inSourceOnly } = orphanState({
    renderedFound: comment.start != null,
    sourceFound: comment.sourceStart != null,
    sourceKnown: comment.original_anchor?.kind === "source_text",
    wholeDocument: aboutWholeDocument(comment),
  });
  comment.orphaned = orphaned;
  comment.inSourceOnly = inSourceOnly;
}

export function createCommentPlacement() {
  // Where to draw each comment, and where its passage is in the source.
  //
  // The two are different questions with different answers. Where to draw it
  // is a question about the page in front of this browser, and the rendered
  // quotation is what answers it. That is display evidence, matched against
  // display text, and nothing follows from it being wrong beyond a mark in the
  // wrong place. Where the passage is in the source is not this browser's
  // question at all. An editor's answer is read from the document's anchor
  // records (`deriveAttachment`), and `placeSources` only translates that
  // answer's file id into a path.
  //
  // When the rendered quotation no longer matches because the passage was
  // edited, the passage's current words at the server's source range are
  // looked for on the page instead, so an edited passage keeps its mark. A
  // comment that the quotation could not place is given this fallback as well.
  //
  // A comment attached by hand is painted from its source range and from
  // nothing else, since its rendered quotation names the passage it used to be
  // about. Its page match is dropped before the fallback runs.
  // `rendered: false` skips the search of the rendered text, for a pass where
  // that text has not changed since the last full pass (the attachments were
  // derived again, which is all that moved).
  // Comments whose current placement is the source-passage fallback below, so a
  // `rendered: false` pass can place again the ones whose hand attachment went.
  const fallbackPlaced = new WeakSet();

  return function placeComments(list, { rendered, docText, docView, mayEdit, session, treeNow }) {
    if (rendered) {
      for (const comment of list) fallbackPlaced.delete(comment);
      const t = perfStart();
      anchorAll(docText || "", list, docText === null ? null : docView);
      perfEnd("lp:reader:anchorAll", t);
    } else {
      const released = list.filter((comment) => fallbackPlaced.has(comment) && !comment.attachment?.attached_by_hand);
      for (const comment of released) fallbackPlaced.delete(comment);
      const t = perfStart();
      if (released.length) anchorAll(docText || "", released, docText === null ? null : docView);
      perfEnd("lp:reader:anchorAll", t);
    }
    if (mayEdit) {
      const t = perfStart();
      placeSources(session, list);
      perfEnd("lp:reader:placeSources", t);
      for (const comment of list) {
        if (!comment.attachment?.attached_by_hand) continue;
        comment.start = comment.end = null;
        comment.orphaned = true;
        // Its quotation placement is suppressed now, whether or not the source
        // fallback below finds the passage, so it is placed by the quotation
        // again once the attachment goes.
        fallbackPlaced.add(comment);
      }
    }
    if (mayEdit && docText !== null) {
      const t = perfStart();
      let tree = null;
      for (const comment of list) {
        if (comment.start != null || comment.sourceStart == null || !comment.sourcePath) continue;
        tree ??= treeNow();
        const text = tree.texts[comment.sourcePath];
        if (typeof text !== "string") continue;
        const format = formatOf(comment.sourcePath) || "";
        const range = documentRangeFor(text, comment.sourceStart, comment.sourceEnd, docText, format);
        if (range) {
          comment.start = range.start;
          comment.end = range.end;
          comment.orphaned = false;
          fallbackPlaced.add(comment);
        }
      }
      perfEnd("lp:reader:sourceFallback", t);
    }
    for (const comment of list) applyAnchorFlags(comment);
  };
}
