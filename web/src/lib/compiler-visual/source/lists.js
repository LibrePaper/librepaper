import { supportsFormat } from "../../prosemirror-shared/formats.js";
import { parseDocument } from "./parse.js";
import { nativeField } from "./field-spelling.js";
import { projectComments } from "../../prosemirror-shared/comments.js";

/** Wrap ordinary sibling paragraphs with native list markers, without rendering inline text. */
export const planList = (snapshot, selection, kind) => plan(snapshot, selection, kind, true);

function plan(snapshot, selection, kind, allowUnwrap, gaps = null) {
  if (!snapshot || !selection || !["bullet", "ordered"].includes(kind) ||
      !supportsFormat(snapshot.format)) return null;
  const { source, format } = snapshot;
  const { anchor, head } = selection;
  if (![anchor, head].every(Number.isInteger) || Math.min(anchor, head) < 0 || Math.max(anchor, head) > source.length) return null;
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  function find(blocks, parent = null) {
    for (const block of blocks) {
      if (block.from > from || block.to < to) continue;
      if (block.children) return block.kind === "container" && !block.role ? find(block.children, block) : null;
    }
    const owner = from === to ? blocks.find(block => block.from <= from && block.to > from) ??
      blocks.findLast(block => block.to === from) : null;
    const selected = owner ? [owner] : blocks.filter(block => block.from < to && block.to > from);
    if (!selected.length || selected[0].from > from || selected.at(-1).to < to) return null;
    const first = blocks.indexOf(selected[0]), last = blocks.indexOf(selected.at(-1));
    const separated = (left, right) => !left || !right || !["prose", "item"].includes(left.kind) ||
      !["prose", "item"].includes(right.kind) || /\r?\n[ \t]*\r?\n/.test(source.slice(left.to - 2, right.from));
    if (!separated(blocks[first - 1], selected[0]) || !separated(selected.at(-1), blocks[last + 1])) return null;
    return { blocks: selected, parent, siblings: blocks, first, last };
  }
  const found = find(snapshot.blocks);
  if (!found) return null;
  const { blocks, parent, siblings, first, last } = found;
  const compact = ["markdown", "quarto", "typst"].includes(format);
  if (allowUnwrap && blocks.length && blocks.every(block => block.kind === "item")) {
    if (siblings[first - 1]?.kind === "item" || siblings[last + 1]?.kind === "item" ||
        parent && parent.children.length !== blocks.length || blocks.some(block => block.task || !block.marker || !block.inline?.length || block.inline.some(field => !nativeField(field)))) return null;
    const bodyEnd = block => {
      const field = block.inline.at(-1);
      return (field.extents || []).reduce((end, extent) => Math.max(end, extent.to), field.to);
    };
    if (from < blocks[0].from + blocks[0].marker.length || to > bodyEnd(blocks.at(-1))) return null;
    // Tight items need a paragraph separator when their markers disappear.
    // Keep existing loose gaps intact and replay the same spacing for proof.
    const changes = blocks.map((block, index) => ({
      from: block.from, to: block.from + block.marker.length, expected: block.marker,
      insert: compact && index && blocks[index - 1].to === block.from
        ? (source[block.from - 2] === "\r" ? "\r\n" : "\n") : "",
    }));
    if (format === "latex") {
      if (!parent) return null;
      changes[0].from = parent.from;
      changes[0].expected = source.slice(parent.from, changes[0].to);
      const end = bodyEnd(blocks.at(-1));
      changes.push({ from: end, to: parent.to, expected: source.slice(end, parent.to), insert: "" });
    }
    let next = source;
    for (const change of [...changes].reverse()) next = next.slice(0, change.from) + change.insert + next.slice(change.to);
    const map = offset => offset - changes.reduce((sum, change) => sum + (offset >= change.to ? change.expected.length - change.insert.length : 0), 0);
    const caret = { anchor: map(anchor), head: map(head) };
    const proof = plan(parseDocument(next, format), caret, kind, false, changes);
    return proof?.source === source ? { source: next, changes, caret } : null;
  }
  return wrapParagraphs(snapshot, selection, kind, blocks, compact, siblings[first - 1], siblings[last + 1], gaps);
}

function wrapParagraphs(snapshot, selection, kind, blocks, compact, previous, following, gaps) {
  const { source, format } = snapshot, { anchor, head } = selection;
  if (!blocks?.length || blocks.some(block => block.kind !== "prose" || block.caption || !block.inline?.length ||
      block.inline.some(field => !nativeField(field)))) return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n", changes = [];
  const environment = kind === "bullet" ? "itemize" : "enumerate";
  // Consume only one blank line between compatible, top-level items.
  // Never absorb a hidden comment, an indented child or another list kind.
  const compatible = b => compact && b?.kind === "item" && !b.task && !b.role &&
    (kind === "bullet" ? b.marker === "- " : format === "typst" ? b.marker === "+ " : /^\d+\. $/.test(b.marker));
  const gap = (left, right) => left && right && /^\r?\n$/.test(source.slice(left.to, right.from));
  const extend = compatible(previous) && gap(previous, blocks[0]);
  const firstNumber = extend && kind === "ordered" && format !== "typst" ? parseInt(previous.marker, 10) + 1 : 1;
  const add = (at, insert, from = at) => changes.push({ from, to: at, expected: source.slice(from, at), insert });
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index], raw = source.slice(block.from, block.to);
    const tail = /\r?\n$/.exec(raw)?.[0].length || 0;
    const body = raw.slice(0, raw.length - tail);
    // Indentation, soft lines and hidden comments need a richer list owner.
    if (format === "latex" && body.startsWith("[")) return null;
    if (!body || /^\s/.test(body) || /[\r\n]/.test(body) || projectComments(body, format).spans.length) return null;
    if (index && (source.slice(blocks[index - 1].to, block.from).trim() ||
        !/\r?\n[ \t]*\r?\n/.test(source.slice(blocks[index - 1].to - 2, block.from)))) return null;
    const marker = format === "latex" ? "\\item " : kind === "bullet" ? "- " : format === "typst" ? "+ " : `${firstNumber + index}. `;
    const left = index ? blocks[index - 1] : previous;
    const tight = compact && (index ? !gaps || gaps[index]?.insert : extend) && gap(left, block);
    add(block.from, (format === "latex" && index === 0 ? `\\begin{${environment}}${newline}` : "") + marker,
      tight ? left.to : block.from);
    if (format === "latex" && index === blocks.length - 1) add(block.to - tail, `${newline}\\end{${environment}}`);
  }
  if (compatible(following) && gap(blocks.at(-1), following)) add(following.from, "", blocks.at(-1).to);
  let next = source;
  for (const change of [...changes].reverse()) next = next.slice(0, change.from) + change.insert + next.slice(change.to);
  const map = offset => offset + changes.reduce((total, change) => total + (change.to < offset || change.to === offset && !change.insert.startsWith(`${newline}\\end{`) ? change.insert.length - change.expected.length : 0), 0);
  if (format === "org") {
    const fresh = parseDocument(next, format);
    if (blocks.some(block => {
      const start = map(block.from);
      return !fresh.blocks.some(item => item.kind === "item" && !item.task &&
        item.inline?.[0]?.from === start + (block.inline[0].from - block.from) &&
        next.slice(start, item.to).trimEnd() === source.slice(block.from, block.to).trimEnd());
    })) return null;
  }
  return { source: next, changes, caret: { anchor: map(anchor), head: map(head) } };
}
