import { applySourceChanges, escapeNativeText, minimalChange } from "../prosemirror-shared/native.js";
import { edge } from "./graphemes.js";
import { nativeField } from "./field-spelling.js";
import { planEdit } from "./model.js";
import { parseDocument } from "./parse.js";
import { scriptMark, styleDelimiter, styleMarks } from "./styles.js";

export const typingStyleField = field => nativeField(field) && field.kind === "prose" &&
  field.extents.length === field.marks.length && field.extents.every(extent => extent.mark) &&
  field.marks.every(mark => styleMarks.includes(mark));

const sameMarks = (left, right) => left.length === right.length && left.every(mark => right.includes(mark));

// Compare only the visible portions of native fields. Typing can divide a field
// in two, or join a new plain character to an adjacent plain field.
function signature(fields, from, to) {
  const runs = [];
  for (const field of fields) {
    const start = Math.max(from, field.from), end = Math.min(to, field.to);
    if (start >= end) continue;
    const marks = [...field.marks].sort();
    const previous = runs.at(-1);
    const text = field.value ?? field.text.slice(start - field.from, end - field.from);
    const kind = nativeField(field) && field.extents.every(extent => extent.mark) ? field.kind : null;
    if (previous?.end === start - from && previous.kind === kind && sameMarks(previous.marks, marks)) {
      previous.end = end - from;
      previous.text += text;
    } else {
      runs.push({ start: start - from, end: end - from, kind, marks, text });
    }
  }
  return runs;
}

const markdownFormat = format => format === "markdown" || format === "quarto";

function spellInsertion(format, text, desired) {
  if (format === "org") return text;
  let escaped = escapeNativeText(text, format);
  if (markdownFormat(format)) {
    escaped = escaped.replace(/[$^~&]/g, char => "\\" + char);
    if (desired.some(scriptMark)) escaped = escaped.replaceAll(" ", "\\ ");
  } else if (format === "typst") {
    escaped = escaped.replace(/[/`]/g, char => "\\" + char);
  }
  return escaped;
}

function styleSpellings(format, marks) {
  const primary = marks.map(mark => styleDelimiter(format, mark));
  if (markdownFormat(format)) {
    const emphasis = primary.map((pair, index) => marks[index] === "em" ? ["_", "_"] : pair);
    return !marks.includes("em") ? [primary] : marks.includes("strong") ? [emphasis, primary] : [primary, emphasis];
  }
  if (format === "typst") {
    const calls = primary.map((pair, index) => marks[index] === "em" ? ["#emph[", "]"]
      : marks[index] === "strong" ? ["#strong[", "]"] : pair);
    return [primary, calls];
  }
  return [primary];
}

function insertStyled(snapshot, field, at, text, desired) {
  const { source, format } = snapshot;
  const firstRemoved = field.extents.findIndex(extent => !desired.includes(extent.mark));
  const retained = firstRemoved < 0 ? field.extents : field.extents.slice(0, firstRemoved);
  const exited = firstRemoved < 0 ? [] : field.extents.slice(firstRemoved).reverse();
  let start = at, leave = "", resume = "";
  const atOpening = exited.every((extent, index) => extent.bodyFrom === (exited[index - 1]?.from ?? at));
  if (exited.length && atOpening) {
    start = exited.at(-1).from;
  } else {
    for (const extent of exited) {
      if (!leave && start === extent.bodyTo) {
        start = extent.to;
      } else {
        leave += source.slice(extent.bodyTo, extent.to);
        resume = source.slice(extent.from, extent.bodyFrom) + resume;
      }
    }
  }

  const local = at - field.from;
  const plain = planEdit(snapshot, { kind: "replace", id: field.id, from: local, to: local, text });
  const change = plain?.changes[0];
  const spellings = [spellInsertion(format, text, desired)];
  if (change?.from === start && change.to === start && plain.changes.length === 1) spellings.unshift(change.insert);

  const added = desired.filter(mark => !retained.some(extent => extent.mark === mark));
  const before = JSON.stringify(signature(snapshot.fields, 0, start));
  const after = JSON.stringify(signature(snapshot.fields, start, source.length));
  for (const delimiters of styleSpellings(format, added)) {
    const open = leave + delimiters.map(pair => pair[0]).join("");
    const close = [...delimiters].reverse().map(pair => pair[1]).join("") + resume;
    for (const spelling of new Set(spellings)) {
      const insert = open + spelling + close;
      const next = source.slice(0, start) + insert + source.slice(start);
      const caret = start + open.length + spelling.length;
      const fresh = parseDocument(next, format, { caret });
      const typed = signature(fresh.fields, start + open.length, caret);
      if (typed.length !== 1 || typed[0].start !== 0 || typed[0].end !== spelling.length ||
          typed[0].kind !== field.kind || typed[0].text !== text || !sameMarks(typed[0].marks, desired)) continue;
      if (signature(fresh.fields, start, start + open.length).length || signature(fresh.fields, caret, start + insert.length).length) continue;
      if (JSON.stringify(signature(fresh.fields, 0, start)) !== before ||
          JSON.stringify(signature(fresh.fields, start + insert.length, next.length)) !== after) continue;
      return { source: next, changes: [{ from: start, to: start, expected: "", insert }], caret };
    }
  }
  return null;
}

// Delimiter runs can fuse when closing a style and immediately opening
// another one. Try an equivalent spelling of the surrounding wrapper first.
function alternateWrappers(snapshot, field) {
  const { source, format } = snapshot;
  const [outer, inner] = field.extents;
  if (markdownFormat(format) && outer && inner && outer.mark === "em" && inner.mark === "strong" &&
      outer.bodyFrom === inner.from && outer.bodyTo === inner.to &&
      source.slice(outer.from, inner.bodyFrom) === "***" && source.slice(inner.bodyTo, outer.to) === "***") {
    return [[{ from: outer.from, to: inner.bodyFrom, insert: "**_" },
      { from: inner.bodyTo, to: outer.to, insert: "_**" }]];
  }
  const spellings = field.extents.flatMap(extent => {
    const open = source.slice(extent.from, extent.bodyFrom);
    const close = source.slice(extent.bodyTo, extent.to);
    const alternate = format === "typst" && open === "*" ? ["#strong[", "]"]
      : format === "typst" && open === "_" ? ["#emph[", "]"]
      : markdownFormat(format) && open === "*" ? ["_", "_"]
      : markdownFormat(format) && open === "_" ? ["*", "*"] : null;
    return alternate && (open !== alternate[0] || close !== alternate[1]) ? [[
      { from: extent.from, to: extent.bodyFrom, insert: alternate[0] },
      { from: extent.bodyTo, to: extent.to, insert: alternate[1] },
    ]] : [];
  });
  return spellings.length > 1 ? [...spellings, spellings.flat()] : spellings;
}

function whitespaceSpellings(snapshot, field, at, desired) {
  if (!markdownFormat(snapshot.format) || field.marks.every(mark => desired.includes(mark))) return [];
  const local = at - field.from;
  const left = /[ \t]+$/.exec(field.text.slice(0, local))?.[0] || "";
  const right = /^[ \t]+/.exec(field.text.slice(local))?.[0] || "";
  const encode = (from, text) => ({ from, to: from + text.length,
    insert: text.replace(/[ \t]/g, char => char === " " ? "&#32;" : "&#9;") });
  return [left && encode(at - left.length, left), right && encode(at, right)].filter(Boolean);
}

// A delimiter rewrite is allowed only if the old visible runs survive.
function visibleRuns(snapshot) {
  return JSON.stringify(signature(snapshot.fields, 0, snapshot.source.length).map(({ text, kind, marks }) => [text, kind, marks]));
}

function planAtCaret(snapshot, field, at, text, desired) {
  const direct = insertStyled(snapshot, field, at, text, desired);
  if (direct) return direct;
  const wrappers = alternateWrappers(snapshot, field);
  const whitespace = whitespaceSpellings(snapshot, field, at, desired);
  const rewrites = whitespace.length ? [...wrappers, whitespace, ...wrappers.map(changes => [...changes, ...whitespace])] : wrappers;
  for (const delimiters of rewrites) {
    const { source, format } = snapshot;
    const changes = delimiters.map(change => ({ ...change, expected: source.slice(change.from, change.to) }));
    const rewritten = applySourceChanges(source, changes);
    const fresh = parseDocument(rewritten, format);
    if (visibleRuns(fresh) !== visibleRuns(snapshot)) continue;
    const shift = changes.filter(change => change.to <= at).reduce((size, change) => size + change.insert.length - change.expected.length, 0);
    const mapped = at + shift;
    const target = fresh.fields.find(item => typingStyleField(item) && item.from <= mapped && mapped <= item.to &&
      sameMarks(item.marks, field.marks));
    if (!typingStyleField(target)) continue;
    const typed = insertStyled(fresh, target, mapped, text, desired);
    if (typed) return { ...typed, changes: [minimalChange(source, typed.source)] };
  }
  return null;
}

/** Type with the desired styles at one native source position. */
export function planTypingStyle(snapshot, field, at, text, names) {
  const { format } = snapshot;
  if (!typingStyleField(field) || !snapshot.fields.includes(field) || !edge(field.text, at - field.from) ||
      field.value != null && at !== field.from && at !== field.to ||
      typeof text !== "string" || !text || /[\p{Cs}\r\n]/u.test(text) ||
      !Array.isArray(names) || names.some(mark => !styleDelimiter(format, mark)) ||
      names.filter(scriptMark).length > 1) return null;

  const desired = styleMarks.filter(mark => names.includes(mark));
  const whitespace = /^\s+$/.test(text);
  const mayOpenStyle = !whitespace || desired.every(mark => field.marks.includes(mark));
  const plan = mayOpenStyle ? planAtCaret(snapshot, field, at, text, desired) : null;
  if (plan || !whitespace || !desired.length) return plan;
  // A space alone can't open a delimiter-based mark. Keep whichever outer
  // styles can actually own it and let the view retain the pending styles.
  for (let end = field.extents.length; end >= 0; end--) {
    const marks = field.extents.slice(0, end).map(extent => extent.mark);
    if (sameMarks(marks, desired) || marks.some(mark => !desired.includes(mark))) continue;
    const seam = planAtCaret(snapshot, field, at, text, marks);
    if (seam) return { ...seam, marks };
  }
  return null;
}
