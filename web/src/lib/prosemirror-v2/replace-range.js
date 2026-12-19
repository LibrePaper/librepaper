import { escapeLiteralText } from "./escapes.js";
import { paragraphStartEscape } from "../prosemirror-shared/native.js";
import { nativeField } from "./field-spelling.js";
import { changedMiddle, edge } from "./graphemes.js";
import { inlineChanges } from "./mark-range.js";
import { parseDocument } from "./parse.js";
import { styleDelimiter, styleMarks } from "./styles.js";

const editable = item => item.id && nativeField(item) &&
  item.extents.every(extent => extent.mark) && item.marks.every(mark => styleMarks.includes(mark));
const paragraph = block => block.kind === "prose" && !block.role && !block.caption;
const startOf = item => Math.min(item.from, ...(item.extents || []).map(extent => extent.from));
const endOf = item => Math.max(item.to, ...(item.extents || []).map(extent => extent.to));

function locate(blocks, from, to) {
  const first = blocks.findIndex(block => block.inline?.some(item => item.from <= from && from <= item.to));
  const last = blocks.findIndex(block => block.inline?.some(item => item.from <= to && to <= item.to));
  if (first >= 0 && last >= first) return { blocks, first, last };
  for (const block of blocks) {
    if (!block.children || block.role === "template" || block.role === "metadata") continue;
    if (block.from <= from && to <= block.to) {
      const found = locate(block.children, from, to);
      if (found) return found;
    }
  }
  return null;
}

function textRuns(raw, value, marks, kind) {
  const run = (raw, value) => ({ raw, value, marks, kind, space: /^\s*$/u.test(value) });
  return raw === value
    ? value.split(/(\s+)/u).filter(Boolean).map(part => run(part, part))
    : [run(raw, value)];
}

function inlineSignature(items, source) {
  const result = [];
  for (const item of items) {
    const runs = item.raw !== undefined ? [item] : editable(item)
      ? textRuns(item.text, item.value ?? item.text, item.marks, item.kind)
      : null;
    if (!runs) {
      result.push(["protected", item.kind, item.codec, item.presentation, item.value,
        source.slice(item.from, item.to), (item.extents || []).map(extent => [
          extent.mark, extent.link, extent.note, extent.code,
          source.slice(extent.from, extent.bodyFrom), source.slice(extent.bodyTo, extent.to),
        ])]);
      continue;
    }
    for (const run of runs) {
      if (!run.value) continue;
      const shape = JSON.stringify([run.kind, run.space ? [] : [...run.marks].sort()]);
      const last = result.at(-1);
      if (last?.[0] === shape) last[1] += run.value;
      else result.push([shape, run.value]);
    }
  }
  return result;
}

function signature(blocks, source, target, inline) {
  const entries = blocks === target?.blocks
    ? [...blocks.slice(0, target.first), { ...blocks[target.first], inline }, ...blocks.slice(target.last + 1)]
    : blocks;
  return entries.map(block => [block.kind, block.role, block.level, block.presentation, block.text,
    block.inline && inlineSignature(block.inline, source),
    block.children && signature(block.children, source, target, inline)]);
}

function render(format, source, preferred, before, added, after, attempt) {
  let raw = "", boundary = 0;
  const atoms = [...before, ...added, ...after].map(run => {
    const from = raw.length;
    raw += run.raw;
    return { ...run, from, to: raw.length, extents: [] };
  });
  if (before.length + added.length) boundary = atoms[before.length + added.length - 1].to;
  const edits = inlineChanges(raw, format, atoms, attempt, source, preferred)
    .sort((left, right) => left.from - right.from);
  let caret = boundary;
  for (const { from, insert } of edits) if (from < boundary) caret += insert.length;
  for (const { from, insert } of edits.reverse()) raw = raw.slice(0, from) + insert + raw.slice(from);
  return { raw, caret };
}

function escapeReplacement(text, format) {
  if (format === "org") return text;
  const raw = escapeLiteralText(text, format);
  if (format === "markdown" || format === "quarto") return raw.replace(/[\^~]/g, "\\$&");
  if (format === "typst") return raw.replace(/[/`]/g, "\\$&");
  return raw;
}

/**
 * Rewrite the native runs touching a text selection, merging sibling prose
 * paragraphs when the selection includes their separator.
 */
export function planReplaceRange(snapshot, { pieces, from, to, text, runs = undefined }) {
  if (!Array.isArray(pieces) || !Number.isInteger(from) || !Number.isInteger(to) || from > to ||
      typeof text !== "string" || /[\r\n\uD800-\uDFFF]/u.test(text) || from === to && !runs) return null;
  const { source, format } = snapshot;
  const target = locate(snapshot.blocks, from, to);
  if (!target) return null;
  const { blocks, first, last } = target;
  const group = blocks.slice(first, last + 1);
  if (first !== last && !group.every(paragraph)) return null;
  const inline = group.flatMap(block => block.inline || []);
  let start = inline.findIndex(item => editable(item) && item.from <= from && from <= item.to);
  let end = inline.findLastIndex(item => editable(item) && item.from <= to && to <= item.to);
  if (start < 0 || end < start) return null;
  // Rebuild wrappers crossing the selection edges, including other fields
  // within the same wrapper. Leave surrounding native spelling untouched.
  let left = startOf(inline[start]), right = endOf(inline[end]);
  while (start > 0 && startOf(inline[start - 1]) < right && endOf(inline[start - 1]) > left) {
    left = Math.min(left, startOf(inline[--start]));
  }
  while (end + 1 < inline.length && startOf(inline[end + 1]) < right && endOf(inline[end + 1]) > left) {
    right = Math.max(right, endOf(inline[++end]));
  }
  const window = inline.slice(start, end + 1);
  if (!window.every(editable)) return null;
  if (inline.slice(0, start).some(item => endOf(item) > left) ||
      inline.slice(end + 1).some(item => startOf(item) < right) ||
      snapshot.commentSpans.some(span => span.from < right && left < span.to)) return null;

  // The only source outside field bodies and native style delimiters that a
  // selection can consume is whitespace inside its own native edges.
  const owned = window.flatMap(item => [[item.from, item.to],
    ...item.extents.flatMap(extent => [[extent.from, extent.bodyFrom], [extent.bodyTo, extent.to]])])
    .sort(([a], [b]) => a - b);
  let covered = left;
  for (const [start, end] of owned) {
    if (start > covered && (covered < from || start > to || source.slice(covered, start).trim())) return null;
    covered = Math.max(covered, end);
  }

  const selected = [], before = [], after = [];
  const preferred = new Map();
  for (const field of window) {
    for (const extent of field.extents) if (!preferred.has(extent.mark)) preferred.set(extent.mark, extent);
    const fromLocal = Math.max(0, from - field.from), toLocal = Math.min(field.text.length, to - field.from);
    if (fromLocal < toLocal) {
      if (!edge(field.text, fromLocal) || !edge(field.text, toLocal) ||
          field.value != null && (fromLocal || toLocal !== field.text.length)) return null;
      selected.push({ id: field.id, from: fromLocal, to: toLocal });
    }
    const keep = (list, start, end) => {
      if (start >= end) return;
      const raw = field.text.slice(start, end);
      list.push(...textRuns(raw, field.value ?? raw, field.marks, field.kind));
    };
    keep(before, 0, Math.min(field.text.length, from - field.from));
    keep(after, Math.max(0, to - field.from), field.text.length);
  }
  if (pieces.length !== selected.length || pieces.some((piece, index) => {
    const actual = selected[index];
    return piece.id !== actual.id || piece.from !== actual.from || piece.to !== actual.to;
  })) return null;
  if (!selected.length && first === last && from !== to) return null;
  // A replacement inside one field inherits the same style as a native
  // field edit. A mixed selection uses plain text unless given explicit runs.
  const inherited = selected.length === 1 && first === last
    ? window.find(field => field.id === selected[0].id).marks : [];
  const input = runs || [{ text, marks: inherited }];
  if (!Array.isArray(input) || input.some(run => typeof run?.text !== "string" ||
      !Array.isArray(run.marks) || run.marks.some(mark => !styleDelimiter(format, mark))) ||
      input.map(run => run.text).join("") !== text) return null;
  const kind = window[0].kind;
  const added = input.flatMap(run => run.text.split(/(\s+)/u).filter(Boolean)
    .map(value => ({ raw: escapeReplacement(value, format), value, marks: run.marks, kind, space: /^\s+$/u.test(value) })));
  const expectedInline = [...inline.slice(0, start), ...before, ...added, ...after, ...inline.slice(end + 1)];
  const wanted = JSON.stringify(signature(snapshot.blocks, source, target, expectedInline));
  const comments = snapshot.commentSpans.map(span => source.slice(span.from, span.to));
  for (const attempt of [0, 1, 2]) {
    let { raw, caret } = render(format, source, preferred, before, added, after, attempt);
    if (left === 0 || source[left - 1] === "\n") {
      const guard = paragraphStartEscape(raw + source.slice(right), 0, format);
      if (guard.insert && guard.to < raw.length) {
        raw = guard.insert + raw.slice(guard.to);
        if (guard.to < caret) caret += guard.insert.length - guard.to;
      }
    }
    const result = source.slice(0, left) + raw + source.slice(right);
    const fresh = parseDocument(result, format, { caret: left + caret });
    if (result === source || JSON.stringify(signature(fresh.blocks, result)) !== wanted ||
        JSON.stringify(fresh.commentSpans.map(span => result.slice(span.from, span.to))) !== JSON.stringify(comments)) continue;
    const original = source.slice(left, right);
    const change = changedMiddle(original, raw);
    return { source: result, changes: [{ from: left + change.from, to: left + change.to,
      expected: original.slice(change.from, change.to), insert: change.insert }], caret: left + caret };
  }
  return null;
}
