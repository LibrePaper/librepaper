import { segments } from "./graphemes.js";
import { escapeNativeText } from "../prosemirror-shared/native.js";
import { escapeAt } from "./escapes.js";
import { styleDelimiter } from "./styles.js";
import { parseDocument } from "./parse.js";
import { planEdit } from "./model.js";
import { nativeField, spelling } from "./field-spelling.js";
import { projectComments } from "../prosemirror-shared/comments.js";

const ownedItems = blocks => blocks.flatMap(block => [block, ...(block.inline || []), ...ownedItems(block.children || [])]);

/** Multiline clipboard text in a native single-line owner; null refuses an empty normalization. */
export function pasteText(snapshot, field, text) {
  if (!field || !/[\r\n]/.test(text) || !["native", "fixed"].includes(spelling(field))) return text;
  const captionOwner = blocks => blocks.some(block => block.from <= field.from && block.to >= field.to && (
    block.caption && block.inline?.includes(field) || block.role === "figure" && block.children?.length === 1 &&
    block.children[0].kind === "prose" && block.children[0].inline?.includes(field) || block.children && captionOwner(block.children)));
  const oneLine = ["cell", "item", "heading"].includes(field.kind) || field.kind === "prose" && captionOwner(snapshot.blocks);
  return oneLine ? text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean).join(" ") || null : text;
}

/**
 * The one contiguous native range behind a visual selection, or null.
 * Pieces are in document order: `{id, from, to}` with native offsets local to a
 * field, or `{from, to}` with the source offsets of an opaque object.
 * A range inside a strong/em body stays bare text. A range that covers the
 * whole body, or crosses either delimiter, grows to the whole wrapper, so no
 * lone delimiter is ever copied. A link grows the same way, except that its
 * whole label is still only text: just crossing a label edge takes the link.
 * So does every other construct without a mark, such as \textsc{...}: the editor
 * shows its body as plain text, and cutting the whole body deletes only that.
 * One call may have several parts, each recorded with the same from and to: a
 * range inside any one part is text, and a range over two parts takes the call.
 * Hidden source inside the range is included.
 * @param {{source: string, fields: any[], blocks: any[], format?: string}} snapshot
 * @param {{id?: string, from: number, to: number}[]} pieces
 * @returns {{from: number, to: number} | null}
 */
export function sourceRange({ source, fields, blocks, format }, pieces) {
  let from = -1, to = 0, previousStart = 0, previousEnd = 0, previousPiece, cellOwners;
  const inverted = new Set(), byId = pieces.length > 1 ? new Map() : null;
  if (byId) for (const field of fields) if (!byId.has(field.id)) byId.set(field.id, field);
  const cellOwner = piece => {
    if (!cellOwners) {
      cellOwners = new Map();
      if (format === "markdown" || format === "quarto") for (const table of ownedItems(blocks).filter(item => item.kind === "table")) {
        const cells = (table.children || []).flatMap(row => row.children || []);
        if (!cells.some(cell => cell.rowspan > 1 || cell.colspan > 1)) continue;
        for (const cell of cells) for (const field of ownedItems([cell])) if (field.id && field.fixed) cellOwners.set(field.id, { table, cell });
      }
    }
    return piece?.id && cellOwners.get(piece.id);
  };
  for (const piece of pieces) {
    const field = piece.id == null ? { from: 0, to: source.length } : byId ? byId.get(piece.id) : fields.find(field => field.id === piece.id);
    if (!field || !Number.isInteger(piece.from) || !Number.isInteger(piece.to)) return null;
    const start = field.from + piece.from, end = field.from + piece.to;
    if (start < field.from || end <= start || end > field.to) return null;
    if (start < previousEnd) {
      const left = cellOwner(previousPiece), right = cellOwner(piece);
      if (end > previousStart || !left || !right || left.table !== right.table || left.cell === right.cell) return null;
      inverted.add(left.table);
    }
    // An escape has no native position between its two ends.
    if (field.value != null && (start !== field.from || end !== field.to)) return null;
    from = from < 0 ? start : Math.min(from, start);
    to = Math.max(to, end);
    previousStart = start; previousEnd = end; previousPiece = piece;
  }
  if (from < 0) return null;
  const items = ownedItems(blocks.filter(block => !(block.from >= to || block.to <= from)));
  const extents = items.flatMap(item => item.extents || []);
  const containers = items.filter(item => item.kind === "table" || item.role === "figure" || item.role === "table-float" || format === "latex" && item.kind === "container" &&
    item.children?.length && item.children.every(child => child.kind === "item"));
  const holdsCell = cell => {
    if (cell.kind !== "cell" || from < cell.from || to > cell.to) return false;
    const lines = cell.children || [cell];
    // Fixed-width multiline cells have disjoint native line pieces, with
    // other columns and rule syntax between them. Only one line copies bare.
    return !lines.some(line => line.inline?.some(field => field.fixed)) ||
      lines.some(line => line.inline?.some(field => field.fixed && from >= field.fixed.from && to <= field.fixed.to));
  };
  const holds = ({ mark, bodyFrom, bodyTo }) => from >= bodyFrom && to <= bodyTo && (!mark || from > bodyFrom || to < bodyTo);
  for (let grown = true; grown;) {
    grown = false;
    for (const owner of containers) {
      const lineEnd = owner.kind === "table" && (format === "markdown" || format === "quarto") && source[owner.to - 1] === "\n";
      const end = owner.to - (lineEnd ? source[owner.to - 2] === "\r" ? 2 : 1 : 0);
      if (to <= owner.from || from >= end || from <= owner.from && to >= end ||
          !inverted.has(owner) && owner.children?.some(child => owner.kind === "table"
            ? child.children?.some(holdsCell)
            : from >= child.from && to <= child.to)) continue;
      from = Math.min(from, owner.from);
      to = Math.max(to, end);
      grown = true;
    }
    for (const extent of extents) {
      if (to <= extent.from || from >= extent.to || from <= extent.from && to >= extent.to) continue;
      if (holds(extent) || !extent.mark && extents.some(part => !part.mark && part.from === extent.from && part.to === extent.to && holds(part))) continue;
      from = Math.min(from, extent.from);
      to = Math.max(to, extent.to);
      grown = true;
    }
  }
  return { from, to };
}

export const richClipboardType = "application/x-librepaper-v2-inline";
const paragraphs = blocks => blocks.flatMap(block => [block, ...paragraphs(block.children || [])]);
// A clipped semantic signature, supplied by the real parser, not an HTML codec.
const signature = (snapshot, from, to) => snapshot.fields.filter(field => field.from < to && field.to > from).map(field =>
  [snapshot.source.slice(Math.max(from, field.from), Math.min(to, field.to)), field.marks]);
/** One editor lifetime owns one trusted fragment. Clipboard data contains only its token. */
export function createRichClipboard() {
  let saved;
  return {
    copy(snapshot, pieces, text, range = undefined) {
      saved = null;
      if (!Array.isArray(pieces) || !pieces.length) return null;
      if (range === undefined) range = sourceRange(snapshot, pieces);
      const first = pieces[0]?.id && snapshot.fields.find(field => field.id === pieces[0].id);
      if (!range || !Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to <= range.from || range.to > snapshot.source.length || first?.kind !== "prose" || !nativeField(first) || first.extents.some(extent => !["strong", "em"].includes(extent.mark)) || snapshot.source.slice(range.from, range.to) !== text) return null;
      // Structural native copies never enter the inline-rich reparse path.
      if (paragraphs(snapshot.blocks).some(block => block.kind === "table" && block.from < range.to && block.to > range.from)) return null;
      const enclosing = (first?.extents || []).filter(extent => extent.mark && range.from >= extent.bodyFrom && range.to <= extent.bodyTo);
      const native = enclosing.map(extent => snapshot.source.slice(extent.from, extent.bodyFrom)).join("") + text +
        [...enclosing].reverse().map(extent => snapshot.source.slice(extent.bodyTo, extent.to)).join("");
      if (/[\r\n]/.test(native)) return null;
      const parsed = parseDocument(native, snapshot.format), block = parsed.blocks[0];
      if (parsed.blocks.length !== 1 || block.kind !== "prose" || !block.inline?.length || !parsed.fields.some(field => field.marks.length) ||
          block.inline.some(field => !field.id || !nativeField(field) || field.value != null ||
            field.marks.some(mark => !["strong", "em"].includes(mark)) || field.extents.some(extent => !["strong", "em"].includes(extent.mark))) ||
          projectComments(native, snapshot.format).spans.length) return null;
      saved = { token: crypto.randomUUID(), format: snapshot.format, text, native, signature: signature(parsed, 0, native.length) };
      return saved.token;
    },
    paste(snapshot, field, from, to, text, token) {
      if (!saved || saved.token !== token || saved.text !== text || saved.format !== snapshot.format ||
          !field || !nativeField(field) || field.kind !== "prose" || field.extents.length || field.value != null ||
          !paragraphs(snapshot.blocks).some(block => block.kind === "prose" && !block.caption && block.inline?.includes(field))) return null;
      const proof = planEdit(snapshot, { kind: "replace", id: field.id, from, to, text: "" });
      const change = proof?.changes[0], start = field.from + from, end = field.from + to;
      if (!change || proof.changes.length !== 1 || change.from !== start || change.to !== end || change.insert) return null;
      const source = snapshot.source.slice(0, start) + saved.native + snapshot.source.slice(end);
      const fresh = parseDocument(source, snapshot.format);
      if (JSON.stringify(signature(fresh, start, start + saved.native.length)) !== JSON.stringify(saved.signature)) return null;
      return { source, changes: [{ from: start, to: end, expected: snapshot.source.slice(start, end), insert: saved.native }], caret: start + saved.native.length };
    },
  };
}


/** Guarded external strong/em runs, confined to one ordinary native field. */
export function planStyledPaste(snapshot, field, from, to, runs, { insideLastMark = false } = {}) {
  if (!field || !snapshot.fields.includes(field) || !nativeField(field) || !["prose", "cell"].includes(field.kind) ||
      field.value != null || field.extents.length || field.marks.length || !Array.isArray(runs) || !runs.length) return null;
  const normalized = [];
  const append = (items, text, marks) => {
    const key = marks.join(","), previous = items.at(-1);
    if (previous?.key === key) previous.text += text;
    else if (text) items.push({ text, marks, key });
  };
  for (const run of runs) {
    if (typeof run?.text !== "string" || !Array.isArray(run.marks) ||
        /[\r\n]/.test(run.text) && (run.text !== "\n\n" || run.marks.length) ||
        run.marks.some(mark => !["strong", "em"].includes(mark))) return null;
    append(normalized, run.text, ["strong", "em"].filter(mark => run.marks.includes(mark)));
  }
  if (!normalized.length) return null;
  const text = normalized.map(run => run.text).join(""), start = field.from + from, end = field.from + to;
  const plain = planEdit(snapshot, { kind: "replace", id: field.id, from, to, text });
  const change = plain?.changes[0];
  if (!change || plain.changes.length !== 1 || change.from !== start || change.to !== end) return null;
  // Decode the one contextual spelling once, so run boundaries share its exact escapes.
  const offsets = [0]; let nativeAt = 0, textAt = 0;
  while (textAt < text.length) {
    if (nativeAt >= change.insert.length) return null;
    const escaped = escapeAt(change.insert, nativeAt, snapshot.format), crlf = change.insert.startsWith("\r\n", nativeAt);
    const value = escaped?.value ?? (crlf ? "\n" : String.fromCodePoint(change.insert.codePointAt(nativeAt)));
    if (!text.startsWith(value, textAt)) return null;
    nativeAt = escaped?.to ?? nativeAt + (crlf ? 2 : value.length);
    textAt += value.length; offsets[textAt] = nativeAt;
  }
  if (nativeAt !== change.insert.length) return null;
  const clusters = segments(text);
  if (clusters === undefined) return null;
  let insert = "", visible = 0, lastClose = 0;
  for (const run of normalized) {
    if (visible && clusters && clusters.containing(visible)?.index !== visible || run.marks.length && run.text.trim() !== run.text) return null;
    if (offsets[visible] == null || offsets[visible + run.text.length] == null) return null;
    const spelling = change.insert.slice(offsets[visible], offsets[visible + run.text.length]);
    const delimiters = run.marks.map(mark => styleDelimiter(snapshot.format, mark));
    // Three adjacent stars are ambiguous. Use the alternate Markdown emphasis spelling inside bold.
    if (delimiters.length === 2 && delimiters[0][0] === "**") delimiters[1] = ["_", "_"];
    lastClose = delimiters.reduce((length, pair) => length + pair[1].length, 0);
    insert += delimiters.map(pair => pair[0]).join("") + spelling + delimiters.reverse().map(pair => pair[1]).join("");
    visible += run.text.length;
  }
  const source = snapshot.source.slice(0, start) + insert + snapshot.source.slice(end), limit = start + insert.length;
  const fresh = parseDocument(source, snapshot.format), actual = [];
  let previousEnd = start;
  for (const item of fresh.fields) if (item.from < limit && item.to > start) {
    if (item.extents.some(extent => extent.from < start || extent.to > limit)) return null;
    if (item.value != null && (item.from < start || item.to > limit)) return null;
    if (actual.length && /\r?\n[ \t]*\r?\n/.test(source.slice(previousEnd, item.from))) append(actual, "\n\n", []);
    append(actual, item.value ?? item.text.slice(Math.max(start, item.from) - item.from, Math.min(limit, item.to) - item.from), item.marks);
    previousEnd = item.to;
  }
  if (JSON.stringify(actual) !== JSON.stringify(normalized)) return null;
  return { source, changes: [{ from: start, to: end, expected: change.expected, insert }], caret: limit - (insideLastMark ? lastClose : 0) };
}

/** Fields whose plain text or complete single style supports pending typing. */
export const typingStyleField = field => nativeField(field) && field.kind === "prose" &&
  (!field.marks.length && !field.extents.length && field.value == null || field.marks.length === 1 && ["strong", "em"].includes(field.marks[0]) &&
    field.extents.length === 1 && field.extents[0].mark === field.marks[0] &&
    field.extents[0].bodyTo === field.to);

/** Insert outside one complete literal style after the caller toggled it off. */
export function planStyleExit(snapshot, field, text) {
  const { source, format } = snapshot, extent = field?.extents?.[0];
  if (!snapshot.fields.includes(field) || !typingStyleField(field) || field.marks.length !== 1 ||
      source.slice(field.from, field.to) !== field.text || typeof text !== "string" || !text || /[\r\n]/.test(text)) return null;
  const at = extent.to;
  let insert = escapeNativeText(text, format);
  if (format === "markdown" || format === "quarto") insert = insert.replaceAll("$", "\\$");
  const next = source.slice(0, at) + insert + source.slice(at), fresh = parseDocument(next, format);
  const belongs = item => item.extents.some(part => part.from === extent.from && part.to === extent.to);
  const retained = fields => fields.filter(belongs).map(({ id, ...item }) => item);
  if (JSON.stringify(retained(snapshot.fields)) !== JSON.stringify(retained(fresh.fields))) return null;
  let cursor = at;
  for (const item of fresh.fields) if (item.to > cursor && item.from <= cursor && cursor < at + insert.length) {
    if (item.marks.length || !nativeField(item) || item.extents.length) return null;
    cursor = Math.min(item.to, at + insert.length);
  }
  if (cursor !== at + insert.length) return null;
  return { changes: [{ from: at, to: at, expected: "", insert }], source: next, caret: at + insert.length };
}
