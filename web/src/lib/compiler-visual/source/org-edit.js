import { parseDocument } from "./parse.js";

function syntaxOf(snapshot) {
  const tokens = new Map();
  function add(kind, from, to, style = false) {
    if (from < to) tokens.set(`${kind}:${from}:${to}`, { kind, from, to, style });
  }
  function visit(block) {
    if (block.kind === "opaque") return add("opaque block", block.from, block.to);
    if (block.role === "figure") {
      const caption = block.children[0];
      add("figure source", block.from, caption?.from ?? block.to);
      if (caption) add("figure source", caption.to, block.to);
    }
    const first = block.inline?.[0];
    if (first && ["heading", "item", "metadata"].includes(block.kind)) {
      const body = Math.min(first.from, ...(first.extents || []).map(extent => extent.from));
      add(block.kind, block.from, body);
      if (block.kind === "heading") {
        const last = block.inline.at(-1);
        const end = Math.max(last.to, ...(last.extents || []).map(extent => extent.to));
        const suffix = /\S.*\S|\S/.exec(snapshot.source.slice(end, block.to));
        if (suffix) add("heading tags", end + suffix.index, end + suffix.index + suffix[0].length);
      }
    }
    for (const item of block.inline || []) {
      if (!item.id || item.value != null) add(item.kind, item.from, item.to);
      for (const extent of item.extents || []) {
        add(`open ${extent.mark || extent.code || "link"}`, extent.from, extent.bodyFrom, Boolean(extent.mark));
        add(`close ${extent.mark || extent.code || "link"}`, extent.bodyTo, extent.to, Boolean(extent.mark));
      }
    }
    if (block.kind === "row") {
      let at = block.from;
      for (const cell of [...block.children, { from: block.to }]) {
        for (const separator of snapshot.source.slice(at, cell.from).matchAll(/\|/g)) {
          add("table delimiter", at + separator.index, at + separator.index + 1);
        }
        at = cell.to;
      }
    }
    for (const child of block.children || []) visit(child);
  }
  for (const block of snapshot.blocks) visit(block);
  for (const span of snapshot.commentSpans || []) add("comment", span.from, span.to);
  return tokens;
}

// Plain prose cannot acquire an Org delimiter when both versions of
// the line start with a letter and contain no structural punctuation.
export function simpleOrgEdit(source, from, to, insert) {
  const start = from ? source.lastIndexOf("\n", from - 1) + 1 : 0;
  const newline = source.indexOf("\n", from), end = newline < 0 ? source.length : newline;
  const proseLine = /^\p{L}[\p{L}\p{M}\p{N} .,!?'’-]*\r?$/u;
  return to <= end && proseLine.test(source.slice(start, end)) &&
    proseLine.test(source.slice(start, from) + insert + source.slice(to, end));
}

/** Verify the native grammar still owns each delimiter and protected region after a semantic edit. */
export function guardOrgEdit(snapshot, op, field, plan) {
  const { changes } = plan;
  if (op.kind === "replace" && field.kind === "prose" && !field.marks.length && !field.extents.length && changes.length === 1) {
    const { from, to, insert } = changes[0];
    if (simpleOrgEdit(snapshot.source, from, to, insert)) return plan;
  }
  const next = syntaxOf(parseDocument(plan.source, "org"));
  const delta = change => change.insert.length - (change.to - change.from);
  const map = (pos, after) => pos + changes.reduce((shift, change) =>
    shift + (change.to < pos || change.to === pos && (after || change.from < pos) ? delta(change) : 0), 0);
  const take = (kind, from, to) => next.delete(`${kind}:${from}:${to}`);
  const splitItem = op.kind === "split" && field.kind === "item";
  for (const token of syntaxOf(snapshot).values()) {
    const overlap = changes.filter(change => change.from < token.to && change.to > token.from);
    if (overlap.length) {
      const unlist = op.kind === "join" && op.side == null && op.from === 0 && field.kind === "item";
      const body = Math.min(field.from, ...(field.extents || []).map(extent => extent.from));
      if ((unlist || splitItem && !field.text) && token.kind === "item" && token.to === body &&
          (overlap[0].from === token.from && overlap[0].to === token.to ||
            unlist && !field.text && !plan.source)) continue;
      if (!token.style || !overlap.some(change => change.from <= token.from && change.to >= token.to)) return null;
      continue;
    }
    if (!take(token.kind, map(token.from, true), map(token.to, false))) return null;
  }
  if (op.kind === "mark" && !field.marks.includes(op.mark)) {
    const [open, close] = changes;
    if (!take(`open ${op.mark}`, open.from, open.from + open.insert.length) ||
        !take(`close ${op.mark}`, close.from + open.insert.length, close.from + open.insert.length + close.insert.length)) return null;
  }
  if (splitItem && field.text) {
    const [change] = changes;
    const start = change.from + (/^\r?\n/.exec(change.insert)?.[0].length || 0);
    if (!take("item", start, plan.caret)) return null;
  }
  return next.size ? null : plan;
}
