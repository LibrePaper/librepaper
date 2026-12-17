// TeX reads a `*` or `[` after `\\` as part of the row end, even on the next line:
// the star vanishes and the bracket becomes a length. A `[` after a booktabs rule
// is its width. `{}` stops that and prints nothing, as for a `[` after \item. It
// stays when the star goes, and the parser always hides it at the start of a row
// and after a line break.

const starFirst = /(?:\s|%[^\n]*\n)*[*[]/y;
/** Whether a `*` or `[` is the first character from `at`, over blanks and comments. */
export function opensWithStar(text, at = 0) {
  starFirst.lastIndex = at;
  return starFirst.test(text);
}

/** Whether only blanks and comments separate `at` from a `\\`, `\\*` or booktabs rule before it. */
export function followsRowEnd(source, at) {
  for (let end = at; ;) {
    const start = source.lastIndexOf("\n", end - 1) + 1;
    const code = source.slice(start, end).replace(/(?<!\\)((?:\\\\)*)%.*/, "$1").trimEnd();
    if (code || start < 2) return /(?:^|[^\\])(?:\\\\)+\*?$|\\(?:(?:top|mid|bottom)rule|tabularnewline\*?|addlinespace(?:\[[^\]]*\])?)$/.test(code);
    end = start - 1;
  }
}

/** Whether only blanks stand between a position and the start of its table cell or the line break before it. */
export function startsTexLine($pos) {
  if (!$pos.parent.isTextblock) return false;
  // A NUL stands for a break node. Text can hold a newline of its own.
  const before = $pos.parent.textBetween(0, $pos.parentOffset, "", leaf => leaf.type.name === "hard_break" ? "\0" : "\ufffc").trimEnd();
  return before.endsWith("\0") || !before && $pos.node(-1).type.name === "table_cell";
}

/** A row's first cell that opens with `{}`, with the braces as hidden padding, or null. */
export function guardedLatexCell(raw) {
  const leading = /^\{\}\s*/.exec(raw)?.[0];
  if (!leading) return null;
  const text = raw.slice(leading.length).trimEnd();
  return { leading, text, trailing: raw.slice(leading.length + text.length) };
}

/** The changes, with `{}` in front of each star or bracket that one of them leaves first in a row. */
export function guardLatexRows({ doc, source, changes, map }) {
  return changes.map(change => {
    if (!(change.insert.trim() ? opensWithStar(change.insert) : opensWithStar(source, change.to)) || !followsRowEnd(source, change.from)) return change;
    const pos = map.toVisual(change.from, 1);
    return Number.isInteger(pos) && startsTexLine(doc.resolve(pos)) ? { ...change, insert: `{}${change.insert}` } : change;
  });
}
