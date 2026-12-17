import { projectComments } from "../prosemirror/comments.js";

/** Wrap ordinary sibling paragraphs with native list markers, without rendering inline text. */
export function planList(snapshot, selection, kind) {
  if (!snapshot || !selection || !["bullet", "ordered"].includes(kind) ||
      !["latex", "typst", "markdown", "quarto"].includes(snapshot.format)) return null;
  const { source, format } = snapshot;
  const { anchor, head } = selection;
  if (![anchor, head].every(Number.isInteger) || Math.min(anchor, head) < 0 || Math.max(anchor, head) > source.length) return null;
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  function find(blocks) {
    for (const block of blocks) {
      if (block.from > from || block.to < to) continue;
      if (block.children) return block.kind === "container" && !block.role ? find(block.children) : null;
    }
    const owner = from === to ? blocks.find(block => block.from <= from && block.to > from) ??
      blocks.findLast(block => block.to === from) : null;
    const selected = owner ? [owner] : blocks.filter(block => block.from < to && block.to > from);
    if (!selected.length || selected[0].from > from || selected.at(-1).to < to) return null;
    const first = blocks.indexOf(selected[0]), last = blocks.indexOf(selected.at(-1));
    const separated = (left, right) => !left || !right || !["prose", "item"].includes(left.kind) ||
      !["prose", "item"].includes(right.kind) || /\r?\n[ \t]*\r?\n/.test(source.slice(left.to - 2, right.from));
    if (!separated(blocks[first - 1], selected[0]) || !separated(selected.at(-1), blocks[last + 1])) return null;
    return selected;
  }
  const blocks = find(snapshot.blocks);
  if (!blocks || blocks.some(block => block.kind !== "prose" || block.caption || !block.inline?.length ||
      block.inline.some(field => field.yaml || field.codec || field.fixed || field.caption || field.gap))) return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n", changes = [];
  const environment = kind === "bullet" ? "itemize" : "enumerate";
  const add = (at, insert) => changes.push({ from: at, to: at, expected: "", insert });
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index], raw = source.slice(block.from, block.to);
    const tail = /\r?\n$/.exec(raw)?.[0].length || 0;
    const body = raw.slice(0, raw.length - tail);
    // Indentation, soft lines and hidden comments need a richer list owner.
    if (format === "latex" && body.startsWith("[")) return null;
    if (!body || /^\s/.test(body) || /[\r\n]/.test(body) || projectComments(body, format).spans.length) return null;
    if (index && (source.slice(blocks[index - 1].to, block.from).trim() ||
        !/\r?\n[ \t]*\r?\n/.test(source.slice(blocks[index - 1].to - 2, block.from)))) return null;
    const marker = format === "latex" ? "\\item " : kind === "bullet" ? "- " : format === "typst" ? "+ " : `${index + 1}. `;
    add(block.from, (format === "latex" && index === 0 ? `\\begin{${environment}}${newline}` : "") + marker);
    if (format === "latex" && index === blocks.length - 1) add(block.to - tail, `${newline}\\end{${environment}}`);
  }
  let next = source;
  for (const change of [...changes].reverse()) next = next.slice(0, change.from) + change.insert + next.slice(change.to);
  const map = offset => offset + changes.reduce((total, change) => total + (change.from < offset || change.from === offset && !change.insert.startsWith(`${newline}\\end{`) ? change.insert.length : 0), 0);
  return { source: next, changes, caret: { anchor: map(anchor), head: map(head) } };
}
