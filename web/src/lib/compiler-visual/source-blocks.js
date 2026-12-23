import { parseDocument } from "./source/parse.js";

// Which native source lies behind one rendered textblock, for the clipboard,
// drag and block deletion. Everything here answers null when the parser and
// the compiler's verified runs do not agree.

const textual = new Set(["prose", "heading", "item", "cell"]);
const overlaps = (a, b) => a.from < b.to && b.from < a.to;

/** The extents of one parsed inline item, its wrappers included. */
const extents = item => [...(item.extents ?? []), item];

/**
 * `runs` are the verified source ranges of the textblock's text, `others`
 * those of every other textblock in the same file.
 */
export function textblockSource(source, format, runs, others) {
  if (!runs.length) return null;
  let parsed;
  try { parsed = parseDocument(source, format); } catch { return null; }
  const found = [];
  (function walk(siblings) {
    siblings.forEach((block, index) => {
      if (block.children) walk(block.children);
      else if (textual.has(block.kind) && runs.some(run => block.from <= run.from && run.to <= block.to))
        found.push({ siblings, index, block });
    });
  })(parsed.blocks);
  if (!found.length) return null;
  const { siblings } = found[0];
  if (found.some(entry => entry.siblings !== siblings)) return null;
  // The parser splits a paragraph at each line. Join the lines that no blank
  // line separates, so that an equation or citation alone on one is included.
  const joins = index => siblings[index]?.kind === "prose" && siblings[index - 1]?.to === siblings[index].from &&
    ["prose", "item"].includes(siblings[index - 1].kind);
  let first = found[0].index, last = found.at(-1).index;
  while (joins(first)) first--;
  while (joins(last + 1)) last++;
  const blocks = siblings.slice(first, last + 1);
  const [head, ...rest] = blocks;
  if (rest.some(block => block.kind !== "prose")) return null;
  const from = head.from, to = blocks.at(-1).to;
  const inline = blocks.flatMap(block => block.inline ?? []);
  if (!inline.length || runs.some(run => run.from < from || run.to > to) ||
      others.some(run => overlaps(run, { from, to }))) return null;
  return { kind: head.kind, from, to, inline, comments: parsed.commentSpans,
    contentFrom: Math.min(...inline.flatMap(extents).map(part => part.from)),
    contentTo: Math.max(...inline.flatMap(extents).map(part => part.to)),
    onlyItem: head.kind === "item" && siblings.filter(block => block.kind === "item").length === 1 };
}

/** Whether `[from, to]` is a self-contained piece of the textblock's source. */
export function balanced(source, span, from, to) {
  if (from >= to || from < span.contentFrom || to > span.contentTo ||
      span.comments.some(comment => overlaps(comment, { from, to }))) return false;
  // A continuation line of a quotation carries the quote marker.
  if (/\n[ \t]*>/.test(source.slice(from, to))) return false;
  const inside = (at, part) => at > part.from && at < part.to;
  return span.inline.flatMap(extents).every(part => inside(from, part) === inside(to, part));
}

/** The whole lines that deleting a block removes, with the blank lines it leaves behind. */
export function blockRemoval(source, format, span) {
  if (!span || span.kind === "cell" || span.onlyItem && format === "latex" ||
      span.comments?.some(comment => overlaps(comment, span))) return null;
  let { from, to } = span;
  const lineFrom = source.lastIndexOf("\n", from - 1) + 1;
  if (!/^[ \t]*$/.test(source.slice(lineFrom, from))) return null;
  from = lineFrom;
  if (source[to - 1] !== "\n") {
    const rest = /^[ \t]*(?:\r?\n|$)/.exec(source.slice(to));
    if (!rest) return null;
    to += rest[0].length;
  }
  if (span.kind === "item") {
    // Deeper lines below an item belong to it and would change owner.
    const indent = /^[ \t]*/.exec(source.slice(from))[0].length;
    const next = /^(?:[ \t]*\r?\n)*([ \t]*)\S/.exec(source.slice(to));
    if (format !== "latex" && next && next[1].length > indent) return null;
    return { from, to };
  }
  to += /^(?:[ \t]*\r?\n)*/.exec(source.slice(to))[0].length;
  if (to === source.length) {
    // The last block takes the blank lines before it instead.
    const blank = /(?:\r?\n[ \t]*)*\r?\n$/.exec(source.slice(0, from));
    if (blank) from = blank.index + (blank[0].startsWith("\r") ? 2 : 1);
  }
  return { from, to };
}
