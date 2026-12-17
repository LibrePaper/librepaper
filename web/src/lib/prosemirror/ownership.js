import { walkInline } from "./inline-walk.js";

/** PM inline content offsets: text uses UTF-16 units; leaves occupy one unit. */
export function inlineSize(content, start = 0) {
  let size = 0;
  for (let index = start; index < content.length; index++) size += content[index].type === "text" ? content[index].text.length : 1;
  return size;
}

/** Describe only ranges proven by the shared native inline walk. */
export function describeInline(source, content, format) {
  const sourceLength = source.length, visualLength = inlineSize(content), runs = [];
  const emit = (kind, sourceFrom, sourceTo, visualFrom, visualTo) => {
    if (sourceFrom === sourceTo && visualFrom === visualTo) return;
    const previous = runs.at(-1);
    if ((kind === "text" || kind === "opaque") && previous?.kind === kind &&
        previous.sourceTo === sourceFrom && previous.visualTo === visualFrom) {
      previous.sourceTo = sourceTo;
      previous.visualTo = visualTo;
    } else runs.push({ kind, sourceFrom, sourceTo, visualFrom, visualTo });
  };
  const complete = walkInline(content, source, 0, sourceLength, format, {
    hidden(at, start, end) { emit("hidden", start, end, at, at); },
    text(text, at, start, end, offsets) {
      if (!offsets) {
        emit(source.slice(start, end) === text ? "text" : "opaque", start, end, at, at + text.length);
        return;
      }
      // Null boundaries protect a decoded unit (including surrogate pairs).
      // Keep it whole; only equal native and visual slices prove literal text.
      for (let from = 0; from < text.length;) {
        let to = from + 1;
        while (to < text.length && offsets[to] == null) to++;
        const sourceFrom = start + offsets[from], sourceTo = start + offsets[to];
        const literal = source.slice(sourceFrom, sourceTo) === text.slice(from, to);
        emit(literal ? "text" : "opaque", sourceFrom, sourceTo, at + from, at + to);
        from = to;
      }
    },
    atom(from, to, start, end, suffixEnd) {
      emit("atom", start, end, from, to);
      if (suffixEnd > end) runs.push({ kind: "hidden", sourceFrom: end, sourceTo: suffixEnd, visualFrom: to, visualTo: to, suffix: true });
    },
  });
  if (!complete) {
    runs.length = 0;
    if (sourceLength || visualLength) runs.push({ kind: "opaque", sourceFrom: 0, sourceTo: sourceLength, visualFrom: 0, visualTo: visualLength });
  }
  return { content, runs, sourceLength, visualLength };
}
