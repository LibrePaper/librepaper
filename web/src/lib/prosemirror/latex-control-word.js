// A LaTeX control word runs to the first character that cannot be in a name, so
// prose placed directly after `\checkmark` needs a terminator to stay prose.
// The same name alphabet as the inline scanners, which count `@` as a letter.
const nameCharacter = /[A-Za-z@]/;
// The parser keeps the blanks after these with the hidden command, so a space
// ends them. Other names take `{}`, which the scanners read as part of the atom.
const blankTerminated = /^(?:item|noindent|question|part|choice|CorrectChoice|Require|Ensure|State|Return|hline|toprule|midrule|bottomrule|endfirsthead|endhead|endfoot|endlastfoot)$/;

/** Name of the control word that ends exactly at end, or null. */
function controlWordBefore(source, end) {
  let start = end;
  while (start > 0 && nameCharacter.test(source[start - 1])) start--;
  if (start === end) return null;
  let slashes = 0;
  while (source[start - 1 - slashes] === "\\") slashes++;
  return slashes % 2 === 1 ? source.slice(start, end) : null;
}

/** The terminator needed between two pieces of LaTeX source, usually none. */
export function controlWordGap(before, after, end = before.length) {
  if (!after || !nameCharacter.test(after[0])) return "";
  const name = controlWordBefore(before, end);
  return name == null ? "" : blankTerminated.test(name) ? " " : "{}";
}

// A command shown as plain source text is edited as text, name included.
const shownAsText = (map, end) => {
  const visual = map.toVisual(end, -1);
  return Number.isInteger(visual) && map.toSource(visual - 1, 1) === end - 1;
};

/** Add terminators to base-coordinate splices that would extend a control word. */
export function terminateControlWords(changes, source, map) {
  if (!Array.isArray(changes)) return changes;
  const ordered = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  const terminated = new Map();
  // Source offset that the text before the next touching splice still ends at.
  let left = null;
  ordered.forEach((change, index) => {
    const previous = ordered[index - 1];
    if (previous?.to !== change.from) left = change.from;
    else if (previous.insert) left = null;
    const touchesNext = ordered[index + 1]?.from === change.to;
    const next = change.insert || (touchesNext ? "" : source.slice(change.to, change.to + 1));
    const gap = left == null ? "" : controlWordGap(source, next, left);
    if (gap && !shownAsText(map, left)) terminated.set(change, { ...change, insert: gap + change.insert });
  });
  return changes.map(change => terminated.get(change) ?? change);
}

/** Whether prose now directly follows an inline atom that ends in a control word. */
export function followsControlWordAtom(doc, pos) {
  const $at = doc.resolve(Math.min(pos, doc.content.size));
  const atom = $at.nodeBefore, next = $at.nodeAfter;
  return Boolean(next?.isText && atom && !atom.isText && controlWordGap(String(atom.attrs.raw ?? atom.attrs.value ?? ""), next.text));
}
