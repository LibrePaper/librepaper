import { styleExtents } from "./styles.js";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const integer = Number.isInteger;


/** Only proven visible owners translate native review ranges; hidden gaps do not. */
export function reviewMap(snapshot, ranges, objects, doc) {
  const entries = [], wrappers = new Map(), source = snapshot.source;
  const add = (from, to, start, end, kind, text = "") => {
    entries.push({ from, to, start, end, kind, text });
  };
  for (const field of snapshot.fields) {
    const range = ranges.get(field.id), text = field.value ?? field.text;
    if (!range) continue;
    add(field.from, field.to, range.from, range.to, field.value == null ? "text" : "escape", text);
    for (const wrapper of styleExtents(field)) {
      const key = `${wrapper.from}:${wrapper.to}:${wrapper.bodyFrom}:${wrapper.bodyTo}`;
      const previous = wrappers.get(key);
      wrappers.set(key, { ...wrapper, start: Math.min(previous?.start ?? range.from, range.from),
        end: Math.max(previous?.end ?? range.to, range.to) });
    }
  }
  doc.descendants((node, pos) => {
    const owner = node.attrs.owner != null && objects.get(node.attrs.owner);
    // Figure owners contain editable captions and are not a single atom.
    if (owner && node.isAtom && !node.isText) {
      add(owner.from, owner.to, pos, pos + node.nodeSize, node.isInline ? "atom" : "block");

    }
  });
  for (const wrapper of wrappers.values()) {
    add(wrapper.from, wrapper.bodyFrom, wrapper.start, wrapper.start, "hidden");
    add(wrapper.bodyTo, wrapper.to, wrapper.end, wrapper.end, "hidden");
  }
  entries.sort((a, b) => a.from - b.from || a.to - b.to);
  let visualEnd = -1, reordered = false;
  for (const entry of entries) if (entry.kind !== "hidden") {
    if (entry.start < visualEnd) reordered = true;
    visualEnd = entry.end;
  }
  const mapped = (entry, offset, assoc) => {
    if (offset === entry.from) return entry.start;
    if (offset === entry.to) return entry.end;
    if (entry.kind === "hidden") return entry.start;
    if (entry.kind === "atom") return assoc < 0 ? entry.end : entry.start;
    if (entry.kind !== "text") return null;
    const local = offset - entry.from;
    if (/[^\x20-\x7e]/.test(entry.text) && segmenter.segment(entry.text).containing(local)?.index !== local) return null;
    return entry.start + local;
  };
  const lower = offset => {
    let low = 0, high = entries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (entries[middle].from < offset) low = middle + 1; else high = middle;
    }
    return low;
  };
  const whole = (entry, offset, side) => {
    if (entry.kind !== "text") return side < 0 ? entry.from : entry.to;
    const part = /[^\x20-\x7e]/.test(entry.text) ? segmenter.segment(entry.text).containing(offset - entry.from) : null;
    return !part || part.index === offset - entry.from ? offset : entry.from + part.index + (side < 0 ? 0 : part.segment.length);
  };
  return {
    /** Visible extent of a native range: hidden ends shrink inward; a partly covered object, escape or cluster counts whole. */
    fit(from, to) {
      if (!integer(from) || !integer(to) || from < 0 || to > source.length || from >= to) return null;
      let first = lower(from), last = lower(to) - 1;
      while (first > 0 && entries[first - 1].to > from) first--;
      while (first <= last && entries[first].kind === "hidden") first++;
      while (first <= last && entries[last].kind === "hidden") last--;
      if (first > last) return null;
      const start = entries[first], end = entries[last];
      return { from: whole(start, Math.max(from, start.from), -1), to: whole(end, Math.min(to, end.to), 1) };
    },
    /** Null keeps the endpoint fast path for monotone projections. */
    fragments(from, to) {
      if (!reordered) return null;
      if (!integer(from) || !integer(to) || from < 0 || to > source.length || from >= to) return [];
      let first = lower(from);
      while (first > 0 && entries[first - 1].to > from) first--;
      const spans = [];
      for (let index = first; index < entries.length && entries[index].from < to; index++) {
        const entry = entries[index];
        if (entry.to <= from || entry.kind === "hidden" || entry.kind === "block") continue;
        const start = mapped(entry, whole(entry, Math.max(from, entry.from), -1), 1);
        const end = mapped(entry, whole(entry, Math.min(to, entry.to), 1), -1);
        if (integer(start) && integer(end) && start < end) spans.push({ from: start, to: end });
      }
      return spans; // DecorationSet orders the disjoint pieces.
    },
    blocks(from, to) {
      const range = this.fit(from, to);
      return range ? entries.slice(lower(range.from), lower(range.to)).filter(entry => entry.kind === "block") : [];
    },
    toVisual(offset, assoc = 1) {
      if (!integer(offset) || offset < 0 || offset > source.length) return null;
      const low = lower(offset);
      const left = entries[low - 1], right = entries[low];
      const candidates = assoc < 0 ? [left, right] : [right, left];
      for (const entry of candidates) if (entry && offset >= entry.from && offset <= entry.to) return mapped(entry, offset, assoc);
      return null;
    },
  };
}

/** Comments and author spans cut to what is visible; a wholly hidden one draws nothing, as in V1. */
export function fitReview({ comments, authors }, map) {
  const fit = items => (items || []).map(item => ({ ...item, ...(map().fit(item.from, item.to) ?? { from: null, to: null }) }));
  return { comments: fit(comments), authors: authors?.spans ? { ...authors, spans: fit(authors.spans) } : authors };
}

/** Author spans are recomputed only after a typing pause, so carry them through one source edit. */
export function shiftAuthors(authors, before, after) {
  if (!authors?.spans?.length) return authors;
  const limit = Math.min(before.length, after.length), delta = after.length - before.length;
  let start = 0, tail = 0;
  while (start < limit && before[start] === after[start]) start++;
  while (tail < limit - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const end = before.length - tail;
  return { ...authors, spans: authors.spans.map(span => ({ ...span,
    from: span.from <= start && span.from < end ? span.from : Math.max(span.from, end) + delta,
    to: span.to >= end && span.to > start ? span.to + delta : Math.min(span.to, start) })) };
}
