// Pandoc example lists: `(@)` and `(@label)` start an item, and `(@label)` in prose refers to the item with that label.
// Both show as one object with their source, in an ordinary paragraph. Nothing here is numbered.
const MARKER = /\(@([\p{L}\p{N}_-]*)\)/uy;
// The marker can follow that of a list item or a footnote, which starts a block of its own.
const ITEM = /^[ \t>\r\n]*(?:(?:[-+*]|[\d#]+[.)]|\[\^[^\]\r\n]+\]:)[ \t]+)?\(@[\p{L}\p{N}_-]*\)[ \t]/u;
const LABELLED = /^[ \t>]*((?:[-+*]|[\d#]+[.)]|\[\^[^\]\r\n]+\]:)[ \t]+)?\(@([\p{L}\p{N}_-]+)\)[ \t]/gmu;
const opensLine = (text, at) => /(?:^|\n)[ \t]*$/.test(text.slice(0, at));

/** The labels of the example items in these blocks. A wrapped line of prose that starts with `(@label)` is no item. */
export const exampleLabels = blocks => new Set(blocks
  .filter(raw => raw.includes("(@") && !/^\s*(?:`{3}|~{3}|\$\$|<!--)/.test(raw))
  .flatMap(raw => raw.split(/\n[ \t>]*\r?\n|:::[^\n]*\n/))
  .flatMap(part => [...part.matchAll(LABELLED)].filter(([, block]) => block || ITEM.test(part)).map(item => item[2])));

/** The `(@)` that starts a line at `at`, or the `(@label)` of an item or a reference to it. Any other `(@label)` holds a citation: null. */
export function exampleAt(source, at, labels) {
  MARKER.lastIndex = at;
  const match = MARKER.exec(source);
  if (!match) return null;
  const marks = !match[1] && /^[ \t]?$/.test(source.charAt(at + match[0].length)) && opensLine(source, at);
  return marks || labels?.has(match[1]) ? match[0] : null;
}

/** A break or a join can make an object of `(@x)`, or text and a citation. Both then count as three positions. */
export const extraExampleSize = node => 2 * node.content.content.filter(({ type, attrs }) => type.name === "raw_inline" && attrs.value.startsWith("(@")).length;

const native = leaf => leaf.attrs.raw ?? leaf.attrs.value ?? "\ufffc";
/** Whether an edit can add, remove or rename an example item, or make one of a reference. It reads only the text near the edit. */
export function touchesExample(doc, from, to) {
  const $from = doc.resolve(from), $to = doc.resolve(to), { parent } = $from;
  if (!parent.isTextblock || parent !== $to.parent) {
    let found = false;
    doc.nodesBetween(from, to, node => !(found ||= node.isTextblock && ITEM.test(node.textBetween(0, Math.min(node.content.size, 80), "", native) + " ")));
    return found;
  }
  const text = (start, end) => parent.textBetween(Math.max(0, start), Math.min(parent.content.size, end), "", native);
  const before = text($from.parentOffset - 80, $from.parentOffset), edited = before + text($from.parentOffset, $to.parentOffset);
  return [...(edited + text($to.parentOffset, $to.parentOffset + 80)).matchAll(/\s*(\(@[\p{L}\p{N}_-]*\))[ \t]*/gu)].some(({ 0: found, index, input }) => {
    const end = index + found.length;
    return index < edited.length && end > before.length || index <= edited.length && end >= before.length && opensLine(input, index);
  });
}
