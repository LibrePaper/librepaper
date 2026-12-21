import { parseDocument } from "../../../src/lib/prosemirror-v2/parse.js";

const known = new WeakSet();
const snapshotKeys = new Set(["source", "format", "blocks", "fields", "commentSpans"]);
const blockKeys = new Set(["kind", "from", "to", "inline", "children", "extents", "text", "marker", "role", "level",
  "task", "header", "colspan", "rowspan", "caption", "presentation", "count"]);
const fieldKeys = new Set(["id", "kind", "from", "to", "text", "marks", "extents", "marker", "codec", "value", "gap"]);
const extentKeys = new Set(["from", "to", "bodyFrom", "bodyTo", "mark", "link", "note", "code"]);
const opaqueKeys = new Set(["kind", "from", "to", "text", "extents"]);
const commentKeys = new Set(["from", "to", "at"]);
const taskKeys = new Set(["box", "boxAt"]);
const branchKinds = new Set(["container", "table", "row"]);
const inlineKinds = new Set(["prose", "heading", "item", "cell"]);
const blockScalars = ["marker", "role", "level", "header", "colspan", "rowspan", "caption", "presentation", "count", "text"];
const fieldScalars = ["marker", "codec", "value", "gap"];
const extentScalars = ["mark", "link", "note", "code"];

const recognized = (item, keys) => item && Object.getPrototypeOf(item) === Object.prototype &&
  Object.keys(item).every(key => keys.has(key)) && Object.getOwnPropertySymbols(item).length === 0;
const bounds = (item, from, to) => Number.isInteger(item.from) && Number.isInteger(item.to) &&
  from <= item.from && item.from <= item.to && item.to <= to;
const scalars = (item, keys) => keys.every(key => item[key] == null || ["string", "number", "boolean"].includes(typeof item[key]));

// These are the Markdown shapes with coordinates the update below knows how to move.
function supported(snapshot) {
  if (known.has(snapshot)) return true;
  const { source, blocks, fields, commentSpans } = snapshot;
  // Editing a word in a multiline LaTeX environment name can change surrounding Markdown blocks.
  if (/\\(?:begin|end)\{[^}\r\n]*[\r\n]/.test(source)) return false;
  if (!recognized(snapshot, snapshotKeys) || !Array.isArray(blocks) || !Array.isArray(fields) || !Array.isArray(commentSpans)) return false;
  let fieldIndex = 0;
  function extentsOf(item, owner) {
    return Array.isArray(item.extents) && item.extents.every(extent => recognized(extent, extentKeys) &&
      bounds(extent, owner.from, owner.to) && Number.isInteger(extent.bodyFrom) && Number.isInteger(extent.bodyTo) &&
      extent.from <= extent.bodyFrom && extent.bodyFrom <= extent.bodyTo && extent.bodyTo <= extent.to &&
      scalars(extent, extentScalars));
  }
  function inlineItem(item, owner) {
    if (!item || !bounds(item, owner.from, owner.to) || typeof item.text !== "string") return false;
    if (item.kind === "opaque") return recognized(item, opaqueKeys) && (!item.extents || extentsOf(item, owner));
    const index = fieldIndex++, descriptor = Object.getOwnPropertyDescriptor(item, "source");
    return recognized(item, fieldKeys) && Object.getOwnPropertyNames(item).length === Object.keys(item).length + 1 &&
      item.id === `f${index}` && item === fields[index] && item.kind === owner.kind && descriptor?.value === source &&
      !descriptor.enumerable && !descriptor.writable && !descriptor.configurable &&
      Array.isArray(item.marks) && item.marks.every(mark => typeof mark === "string") && extentsOf(item, owner) &&
      scalars(item, fieldScalars);
  }
  function siblings(items, from, to) {
    for (const block of items) {
      if (!recognized(block, blockKeys) || !bounds(block, from, to) ||
          !scalars(block, blockScalars) ||
          block.extents && !extentsOf(block, block)) return false;
      if (block.task && (!recognized(block.task, taskKeys) || typeof block.task.box !== "string" ||
          !Number.isInteger(block.task.boxAt) || block.task.boxAt < block.from || block.task.boxAt >= block.to)) return false;
      if (branchKinds.has(block.kind)) {
        if (block.inline || !Array.isArray(block.children) || !siblings(block.children, block.from, block.to)) return false;
      } else if (inlineKinds.has(block.kind)) {
        if (block.children || !Array.isArray(block.inline) || !block.inline.every(item => inlineItem(item, block))) return false;
        // A prior caret in pipe-cell padding can make the old parse include spaces that the new caret hides.
        if (block.kind === "cell" && /[ \t]/.test(source[(block.inline.at(-1)?.to ?? block.from) - 1] ?? "")) return false;
      } else if (block.kind !== "opaque" || typeof block.text !== "string" || block.children || block.inline) return false;
      from = block.to;
    }
    return true;
  }
  if (!siblings(blocks, 0, source.length) || fieldIndex !== fields.length) return false;
  let end = 0, removed = 0;
  for (const span of commentSpans) {
    if (!recognized(span, commentKeys) || !bounds(span, end, source.length) || span.from === span.to || span.at !== span.from - removed) return false;
    end = span.to;
    removed += span.to - span.from;
  }
  known.add(snapshot);
  return true;
}

const simple = /^[A-Za-z][A-Za-z0-9 .,!?']*$/;
function plain(block, text, from, to) {
  const field = block?.inline?.[0];
  return block?.kind === "prose" && !block.role && !block.marker && !block.caption && !block.extents?.length &&
    block.inline?.length === 1 && field?.id && field.from === from && field.to === to && field.text === text &&
    field.marks?.length === 0 && field.extents?.length === 0 && field.value == null && !field.codec && !field.gap;
}

/** Rebuild absolute source offsets after an already validated one-character Markdown edit. */
export function incrementalSnapshot(before, source, change) {
  if (before?.format !== "markdown" || typeof source !== "string" || !change || typeof before.source !== "string") return null;
  const { from, to, insert, expected } = change, old = before.source;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > old.length || typeof insert !== "string" ||
      !(from === to && expected === "" && insert.length === 1 && /^[A-Za-z ]$/.test(insert) ||
        to === from + 1 && insert === "" && /^[A-Za-z ]$/.test(expected)) || expected !== old.slice(from, to)) return null;
  const delta = insert.length - (to - from);
  const { blocks, fields, commentSpans } = before;
  if (source.length !== old.length + delta || !Array.isArray(blocks)) return null;
  let low = 0, high = blocks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (blocks[middle]?.from <= from) low = middle + 1;
    else high = middle;
  }
  const index = low - 1, block = blocks[index], start = block?.from;
  if (start == null || start < 2 || from < start + 3 || old[start - 1] !== "\n") return null;
  const left = old.lastIndexOf("\n", start - 2) + 1;
  if (!/^[ \t]*\r?\n$/.test(old.slice(left, start))) return null;
  const endLine = old.indexOf("\n", start);
  if (endLine < 0 || block.to !== endLine + 1) return null;
  const right = old.indexOf("\n", block.to);
  if (right < 0 || !/^[ \t]*\r?\n$/.test(old.slice(block.to, right + 1))) return null;
  const end = old[endLine - 1] === "\r" ? endLine - 1 : endLine, text = old.slice(start, end);
  if (to >= end || !simple.test(text) || text.endsWith(" ") || !plain(block, text, start, end) || !supported(before) ||
      commentSpans.some(span => span.from < block.to && span.to > start)) return null;
  const nextText = source.slice(start, end + delta);
  if (!simple.test(nextText) || nextText.endsWith(" ")) return null;
  const local = parseDocument(source.slice(start, block.to + delta), "markdown");
  if (local.blocks.length !== 1 || local.fields.length !== 1 || !plain(local.blocks[0], nextText, 0, nextText.length)) return null;

  const shiftedExtents = new WeakMap(), shiftedArrays = new WeakMap();
  function shiftExtents(extents) {
    if (!extents?.length) return extents;
    if (!shiftedArrays.has(extents)) shiftedArrays.set(extents, extents.map(extent => {
      if (!shiftedExtents.has(extent)) shiftedExtents.set(extent, { ...extent, from: extent.from + delta, to: extent.to + delta,
        bodyFrom: extent.bodyFrom + delta, bodyTo: extent.bodyTo + delta });
      return shiftedExtents.get(extent);
    }));
    return shiftedArrays.get(extents);
  }
  const changed = block.inline[0];
  const nextFields = fields.map(field => {
    const copy = { ...field };
    if (field === changed) { copy.to += delta; copy.text = nextText; }
    else if (field.from >= block.to) { copy.from += delta; copy.to += delta; copy.extents = shiftExtents(field.extents); }
    Object.defineProperty(copy, "source", { value: source });
    return copy;
  });
  function copyBlock(item, shift, changed = false) {
    if (!shift && !item.children && !item.inline) return item;
    const copy = { ...item };
    if (shift) {
      copy.from += delta;
      if (item.extents) copy.extents = shiftExtents(item.extents);
      if (item.task) copy.task = { ...item.task, boxAt: item.task.boxAt + delta };
    }
    if (changed || shift) copy.to += delta;
    if (item.children) copy.children = item.children.map(child => copyBlock(child, shift));
    if (item.inline) copy.inline = item.inline.map(field => field.id ? nextFields[Number(field.id.slice(1))] : copyBlock(field, shift));
    return copy;
  }
  const snapshot = { source, format: before.format, blocks: blocks.map((item, i) => copyBlock(item, i > index, i === index)),
    fields: nextFields, commentSpans: commentSpans.map(span => span.from >= block.to ?
      { from: span.from + delta, to: span.to + delta, at: span.at + delta } : span) };
  known.add(snapshot);
  return { snapshot, index };
}
