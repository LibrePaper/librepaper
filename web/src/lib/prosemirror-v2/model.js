import { markdownInlineAt } from "./markdown-native.js";
import { encodeTypstString } from "./typst-string.js";
import { encodeCaptionEdit } from "./cells.js";
import { encodeYamlEdit } from "./yaml.js";
import { fitFixedEdit } from "./fixed.js";
import { guardLinkEdit } from "./links.js";
import { escapeNativeText, paragraphStartEscape } from "../prosemirror/native.js";

const formats = new Set(["latex", "typst", "markdown", "quarto"]);
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const edge = (text, offset) => {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return false;
  if (offset === 0 || offset === text.length || !/[^\x20-\x7e]/.test(text)) return true;
  if (!segmenter) return false;
  for (const part of segmenter.segment(text)) if (part.index === offset) return true;
  return false;
};
const validText = text => {
  if (typeof text !== "string") return false;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = text.charCodeAt(++index);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
};
function encode(text, format, source, from, to, kind, preserveMarker = true) {
  const lineStart = source.lastIndexOf("\n", from - 1) + 1, before = source.slice(lineStart, from);
  let insert = escapeNativeText(text, format, before);
  if ((format === "markdown" || format === "quarto") && insert.endsWith("!") && source[to] === "[" &&
      markdownInlineAt(source, to, source.length)?.bodyFrom != null) insert = insert.slice(0, -1) + "\\!";
  if (format === "typst") {
    insert = insert.replace(/\/(?=[/*])/g, "\\/").replace(/`/g, "\\`");
    if (before.endsWith("/") && insert.startsWith("/")) insert = "\\" + insert;
    if (insert.endsWith("/") && /[/*]/.test(source[to] || "")) insert = insert.slice(0, -1) + "\\/";
  }
  const lineBefore = before.slice(before.lastIndexOf("\n") + 1);
  if (/^[A-Za-z]/.test(insert) && format === "latex" && /\\[A-Za-z@]+$/.test(lineBefore)) insert = "{}" + insert;
  if (/^[\p{L}\p{N}_]/u.test(insert) && format === "typst") {
    const sigil = /#[A-Za-z_][\w.-]*$|@[\w:.-]+$/.exec(lineBefore);
    if (sigil) {
      let at = sigil.index;
      while (at && lineBefore[at - 1] === "\\") at--;
      if ((sigil.index - at) % 2 === 0) insert = (sigil[0][0] === "#" ? ";" : "\\") + insert;
    }
  }
  let caret = from + insert.length;
  if (kind === "prose") {
    const start = lineStart, prefix = before;
    const lineEnd = source.indexOf("\n", to), tail = source.slice(to, lineEnd < 0 ? source.length : lineEnd);
    const line = prefix + insert + tail, guard = paragraphStartEscape(line, 0, format);
    const original = source.slice(start, lineEnd < 0 ? source.length : lineEnd);
    const prior = preserveMarker ? paragraphStartEscape(original, 0, format) : null;
    const existing = prior?.insert && original.slice(0, prior.to + 1) === line.slice(0, prior.to + 1);
    if (guard.insert && !existing) {
      const length = prefix.length + insert.length;
      insert = guard.insert + line.slice(guard.to, Math.max(length, guard.to));
      to += Math.max(0, guard.to - length);
      caret = start + length + (guard.to <= length ? 1 : 0);
      from = start;
    }
  }
  return { from, to, insert, caret };
}
function paste(snapshot, field, from, to, text) {
  const context = contextOf(snapshot.blocks, field), source = snapshot.source, format = snapshot.format;
  if (!context || context.siblings !== snapshot.blocks || context.block.kind !== "prose" || field.kind !== "prose" ||
      !plainBlock(source, context.block, field)) return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n", lines = text.replace(/\r\n?|\n/g, "\n").split("\n");
  if ((format === "markdown" || format === "quarto") && lines.some(line => /^(?: {4}|\t)/.test(line))) return null;
  const start = source.lastIndexOf("\n", from - 1) + 1, lineEnd = source.indexOf("\n", to);
  const end = lineEnd < 0 ? source.length : lineEnd;
  const first = encode(lines[0], format, source.slice(start, end), from - start, end - start, "prose");
  const last = encode(lines.at(-1), format, source.slice(to, end), 0, 0, "prose", false);
  if (!first || !last) return null;
  const middle = lines.slice(1, -1).map(line => encode(line, format, "", 0, 0, "prose", false)?.insert);
  if (middle.some(line => line == null)) return null;
  const prefix = [first.insert, ...middle].join(newline) + newline;
  return finish(source, start + first.from, to + last.to, prefix + last.insert, start + first.from + prefix.length + last.caret);
}
function finish(source, from, to, insert, caret = from + insert.length) {
  const change = { from, to, expected: source.slice(from, to), insert };
  return { changes: [change], source: source.slice(0, from) + insert + source.slice(to), caret };
}

function wrappersFor(field, source) {
  const wrappers = field.wrappers || [];
  if (!Array.isArray(wrappers) || wrappers.length && field.source !== source) return null;
  let outer = { bodyFrom: 0, bodyTo: source.length };
  for (const wrapper of wrappers) {
    if (!["strong", "em"].includes(wrapper.mark) ||
        ![wrapper.from, wrapper.to, wrapper.bodyFrom, wrapper.bodyTo].every(Number.isInteger) ||
        wrapper.from < outer.bodyFrom || wrapper.to > outer.bodyTo || wrapper.from >= wrapper.bodyFrom ||
        wrapper.bodyFrom > field.from || wrapper.bodyTo < field.to || wrapper.bodyTo >= wrapper.to) return null;
    outer = wrapper;
  }
  return wrappers;
}
function removeMarks(source, field, wrappers, mark) {
  let from = field.from, to = field.to;
  const changes = [];
  for (let index = wrappers.length - 1; index >= 0; index--) {
    const wrapper = wrappers[index];
    if (wrapper.mark === mark) {
      if (wrapper.bodyFrom !== from || wrapper.bodyTo !== to) return null;
      changes.push({ from: wrapper.from, to: wrapper.bodyFrom, expected: source.slice(wrapper.from, wrapper.bodyFrom), insert: "" },
        { from: wrapper.bodyTo, to: wrapper.to, expected: source.slice(wrapper.bodyTo, wrapper.to), insert: "" });
    }
    if (wrapper.bodyFrom === from && wrapper.bodyTo === to) { from = wrapper.from; to = wrapper.to; }
  }
  if (!changes.length) return null;
  changes.sort((a, b) => a.from - b.from);
  let result = "", cursor = 0, caret = field.to;
  for (const change of changes) {
    if (change.from < cursor) return null;
    result += source.slice(cursor, change.from);
    cursor = change.to;
    if (change.to <= field.to) caret -= change.to - change.from;
  }
  return { changes, source: result + source.slice(cursor), caret };
}

function contextOf(blocks, field, ancestors = []) {
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.inline?.some(item => item.id === field.id)) return { block, siblings: blocks, index, ancestors };
    const nested = block.children && contextOf(block.children, field, [...ancestors, block]);
    if (nested) return nested;
  }
  return null;
}
function plainBlock(source, block, field) {
  return block?.inline?.length === 1 && block.inline[0].id === field.id && !(field.marks || []).length &&
    Number.isInteger(block.from) && Number.isInteger(block.to) && block.from <= field.from && block.to >= field.to &&
    !source.slice(block.from, field.from).trim() && !source.slice(field.to, block.to).trim();
}

/** Apply a semantic operation to one immutable native-source snapshot. */
export function planEdit(snapshot, op) {
  const plan = planChange(snapshot, op);
  const field = plan && snapshot.fields[Number(op.id.slice(1))];
  return plan && field.link ? guardLinkEdit(field, plan) : plan;
}
function ownedField(snapshot, id) {
  if (!snapshot || typeof snapshot.source !== "string" || !formats.has(snapshot.format) ||
      !Array.isArray(snapshot.fields) || !Array.isArray(snapshot.blocks)) return null;
  const { source, format } = snapshot;
  if (typeof id !== "string" || !/^f(?:0|[1-9]\d*)$/.test(id)) return null;
  const field = snapshot.fields[Number(id.slice(1))];
  if (!field || field.id !== id) return null;
  const marks = field.marks || [];
  if (!["prose", "heading", "cell", "item"].includes(field.kind) || !Number.isInteger(field.from) || !Number.isInteger(field.to) || field.from < 0 || field.to < field.from || field.to > source.length ||
      !validText(field.text) || source.slice(field.from, field.to) !== field.text ||
      !Array.isArray(marks) || marks.some(mark => mark !== "strong" && mark !== "em")) return null;
  if (field.source != null && field.source !== source) return null;
  const wrappers = wrappersFor(field, source);
  if (!wrappers || marks.some(mark => !wrappers.some(wrapper => wrapper.mark === mark)) && wrappers.length) return null;
  return { field, marks, wrappers };
}
const fieldEdges = (field, from, to) => edge(field.text, from) && edge(field.text, to) && to >= from &&
  (field.value == null || (from === 0 || from === field.text.length) && (to === 0 || to === field.text.length));

function planChange(snapshot, op) {
  if (!op) return null;
  const owned = ownedField(snapshot, op.id);
  if (!owned) return null;
  const { source, format } = snapshot, { field, marks, wrappers } = owned;
  const localFrom = op.from, localTo = op.kind === "split" ? localFrom : op.to;
  if (op.kind !== "join" && !fieldEdges(field, localFrom, localTo)) return null;
  if ((field.yaml || field.codec) && (op.kind !== "replace" || /[\r\n]/.test(op.text))) return null;
  if (field.codec && (field.codec !== "typst-string" || format !== "typst")) return null;
  const from = field.from + localFrom, to = field.from + localTo;
  if (op.kind === "replace") {
    if (!validText(op.text)) return null;
    // At the start of some LaTeX environments, TeX would read this "[" as an argument.
    if (field.bracket && /^\s*\[/.test(field.text.slice(0, localFrom) + op.text + field.text.slice(localTo))) return null;
    if (/[\r\n]/.test(op.text)) return paste(snapshot, field, from, to, op.text);
    if (field.yaml || field.codec === "typst-string") {
      const insert = field.yaml ? null : encodeTypstString(op.text);
      const encoded = field.yaml ? encodeYamlEdit(source, field, from, to, op.text)
        : insert == null ? null : { from, to, insert, caret: from + insert.length };
      return encoded && finish(source, encoded.from, encoded.to, encoded.insert, encoded.caret);
    }
    if (!op.text && localFrom === 0 && localTo === field.text.length && marks.length) {
      if (field.fixed || field.caption || field.yaml) return null;
      if (!wrappers.length) return null;
      let start = from, end = to;
      for (let index = wrappers.length - 1; index >= 0; index--) {
        const wrapper = wrappers[index];
        if (wrapper.bodyFrom !== start || wrapper.bodyTo !== end) break;
        start = wrapper.from;
        end = wrapper.to;
      }
      const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
      if (format === "latex" && /\\[A-Za-z@]+\s*$/.test(before) ||
          format === "typst" && /#[A-Za-z_][\w.-]*$/.test(before) && /^[\p{L}\p{N}_[(]/u.test(source.slice(end))) return null;
      return finish(source, start, end, "");
    }
    let encoded = encode(op.text, format, source, from, to, field.kind);
    if (encoded && field.fixed) encoded = fitFixedEdit(source, field, encoded);
    if (encoded && field.caption) encoded = encodeCaptionEdit(field.caption, encoded);
    return encoded ? finish(source, encoded.from, encoded.to, encoded.insert, encoded.caret) : null;
  }
  if (field.fixed || field.caption || field.yaml) return null;
  if (op.kind === "mark") {
    if (!["strong", "em"].includes(op.mark)) return null;
    if (marks.includes(op.mark)) return localFrom === 0 && localTo === field.text.length
      ? removeMarks(source, field, wrappers, op.mark) : null;
    if (from === to) return null;
    const text = source.slice(from, to);
    if (text.trim() !== text || /[\r\n]/.test(text)) return null;
    if (format === "typst" && /[\p{L}\p{N}]/u.test((field.text[localFrom - 1] || "") + (field.text[localTo] || ""))) return null;
    const open = format === "latex" ? op.mark === "strong" ? "\\textbf{" : "\\emph{"
      : op.mark === "strong" && format !== "typst" ? "**" : op.mark === "em" && format === "typst" ? "_" : "*";
    const close = format === "latex" ? "}" : open;
    // Insert only the delimiters, so text a peer types inside stays inside.
    return { changes: [{ from, to: from, expected: "", insert: open }, { from: to, to, expected: "", insert: close }],
      source: source.slice(0, from) + open + text + close + source.slice(to), caret: from + open.length + text.length };
  }
  if (op.kind !== "split" && op.kind !== "join") return null;
  const context = contextOf(snapshot.blocks, field);
  if (!context || context.block.inline?.length !== 1 || context.block.inline[0].id !== field.id || marks.length) return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  if (op.kind === "split") {
    if (context.block.kind === "prose" && field.kind === "prose" && plainBlock(source, context.block, field)) return finish(source, from, from, newline.repeat(2));
    if (context.block.kind !== "item" || field.kind !== "item" || typeof field.marker !== "string" || !field.marker) return null;
    const markerFrom = field.from - field.marker.length;
    const lineFrom = source.lastIndexOf("\n", markerFrom - 1) + 1;
    const indent = source.slice(lineFrom, markerFrom);
    if (markerFrom < context.block.from || /[\r\n]/.test(field.marker) || source.slice(markerFrom, field.from) !== field.marker ||
        /[^ \t]/.test(indent + source.slice(context.block.from, markerFrom)) || source.slice(field.to, context.block.to).trim()) return null;
    return finish(source, from, from, newline + indent + field.marker);
  }
  const previous = context.siblings[context.index - 1], other = previous?.inline?.[0];
  if (context.block.kind !== "prose" || field.kind !== "prose" || !plainBlock(source, context.block, field) || previous?.kind !== "prose" || !other ||
      !plainBlock(source, previous, other) || source.slice(other.from, other.to) !== other.text) return null;
  const gap = source.slice(other.to, field.from);
  if (gap.trim() || !/\r?\n[ \t]*\r?\n/.test(gap)) return null;
  return finish(source, other.to, field.from, "");
}

/** Replace one proven contiguous literal span; offsets in pieces are native-local. */
export function planSpan(snapshot, op) {
  if (!op) return null;
  const { pieces, text } = op;
  if (!Array.isArray(pieces) || pieces.length < 2 || !validText(text) || /[\r\n]/.test(text)) return null;
  let first, last, parent, firstWrappers, firstMarks, previousEnd = null;
  const wrapperKeys = ["mark", "from", "to", "bodyFrom", "bodyTo"];
  for (const piece of pieces) {
    if (!piece) return null;
    const owned = ownedField(snapshot, piece.id);
    if (!owned) return null;
    const { field, wrappers, marks } = owned;
    if (field.fixed || field.caption || field.yaml || field.codec || field.link ||
        !fieldEdges(field, piece.from, piece.to) || piece.from === piece.to) return null;
    const context = contextOf(snapshot.blocks, field);
    if (!context || !["prose", "item", "cell"].includes(context.block.kind) || context.block.caption ||
        !context.block.inline.includes(field) || context.ancestors.some(owner => owner.role === "template" || owner.role === "metadata")) return null;
    if (!first) { first = field; parent = context.block; firstWrappers = wrappers; firstMarks = marks; }
    else if (context.block !== parent || field.kind !== first.kind ||
      marks.length !== firstMarks.length || marks.some((mark, index) => mark !== firstMarks[index]) ||
      wrappers.length !== firstWrappers.length || wrappers.some((wrapper, index) =>
        wrapperKeys.some(key => wrapper[key] !== firstWrappers[index][key]))) return null;
    const from = field.from + piece.from, to = field.from + piece.to;
    if (previousEnd != null && from !== previousEnd) return null;
    previousEnd = to;
    last = field;
  }
  // The proven range is one native field for the existing codec and guards;
  // no new decoding, escaping or structural replacement path is introduced.
  const combined = { ...first, to: last.to, text: snapshot.source.slice(first.from, last.to), source: snapshot.source };
  delete combined.value;
  const fields = snapshot.fields.slice();
  fields[Number(first.id.slice(1))] = combined;
  return planEdit({ ...snapshot, fields }, { kind: "replace", id: first.id, from: pieces[0].from,
    to: last.from + pieces.at(-1).to - first.from, text });
}
