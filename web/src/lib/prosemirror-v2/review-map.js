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
    for (const wrapper of field.wrappers || []) {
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
  return {
    toVisual(offset, assoc = 1) {
      if (!integer(offset) || offset < 0 || offset > source.length) return null;
      let low = 0, high = entries.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (entries[middle].from < offset) low = middle + 1;
        else high = middle;
      }
      const left = entries[low - 1], right = entries[low];
      const candidates = assoc < 0 ? [left, right] : [right, left];
      for (const entry of candidates) if (entry && offset >= entry.from && offset <= entry.to) return mapped(entry, offset, assoc);
      return null;
    },
  };
}
