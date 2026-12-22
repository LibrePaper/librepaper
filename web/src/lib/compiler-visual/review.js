import { createReviewPlugin, flushPendingSelection, updateReview } from "../prosemirror-shared/review.js";
import { reviewMap, shiftAuthors } from "../prosemirror-shared/review-map.js";

// Only the active file's verified literal intervals participate. Even when
// source order is monotone, enclosing one large span could highlight generated
// output or text from an include between two writable leaves.
export function compilerReviewMap(source, file, intervals, doc) {
  const fields = [];
  for (const { file: owner, from, to, lo, hi } of intervals) {
    if (owner !== file || to - from !== hi - lo) continue;
    fields.push({ field: { from, to, text: source.slice(from, to) }, range: { from: lo, to: hi } });
  }
  return reviewMap({ source }, fields, new Map(), doc, true);
}

export function compilerReview(format, source, data, projection) {
  let authors = data?.authors, revision = source, peers = [], cached;
  function lookup() {
    const current = projection();
    if (!current || current.source !== source) return null;
    const { file, doc, intervals } = current;
    if (cached?.doc !== doc || cached.intervals !== intervals)
      cached = { source, format, doc, intervals, map: compilerReviewMap(source, file, intervals, doc) };
    return cached;
  }
  function refresh(view) {
    const review = revision === source ? data : null;
    updateReview(view, { ...review, source, format, peers });
  }
  return {
    plugin: createReviewPlugin(null, lookup),
    refresh,
    sourceChanged(next) {
      if (source === next) return;
      if (data?.authors) data = { ...data, authors: shiftAuthors(data.authors, source, next) };
      source = next;
      cached = null;
    },
    setReview(view, next) {
      data = next?.authors && next.authors === authors ? { ...next, authors: data.authors } : next;
      authors = next?.authors;
      revision = source;
      flushPendingSelection(view);
      refresh(view);
    },
    setPresence(view, next) {
      if (!peers.length && !next.length) return;
      peers = next;
      flushPendingSelection(view);
      refresh(view);
    },
  };
}
