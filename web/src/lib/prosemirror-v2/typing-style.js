import { escapeInlineText } from "../prosemirror-shared/escapes.js";
import { isMarkdownFamily } from "../prosemirror-shared/formats.js";
import { edge } from "../prosemirror-shared/graphemes.js";
import { nativeField } from "./field-spelling.js";
import { planEdit } from "./model.js";
import { parseDocument } from "./parse.js";
import { planReplaceRange } from "./replace-range.js";
import { alternativeStyleDelimiter, scriptMark, styleDelimiter, styleMarks } from "../prosemirror-shared/styles.js";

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

function spellInsertion(format, text, desired) {
  let escaped = escapeInlineText(text, format);
  if (isMarkdownFamily(format)) {
    escaped = escaped.replaceAll("&", "\\&");
    if (desired.some(scriptMark)) escaped = escaped.replaceAll(" ", "\\ ");
  }
  return escaped;
}

function styleSpellings(format, marks) {
  const primary = marks.map(mark => styleDelimiter(format, mark));
  if (isMarkdownFamily(format)) {
    const emphasis = primary.map((pair, index) => marks[index] === "em" ? alternativeStyleDelimiter(format, "em") : pair);
    return !marks.includes("em") ? [primary] : marks.includes("strong") ? [emphasis, primary] : [primary, emphasis];
  }
  if (format === "typst") {
    const calls = primary.map((pair, index) => alternativeStyleDelimiter(format, marks[index]) ?? pair);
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

function planAtCaret(snapshot, field, at, text, desired) {
  return insertStyled(snapshot, field, at, text, desired) ??
    planReplaceRange(snapshot, { pieces: [], from: at, to: at, text, runs: [{ text, marks: desired }] });
}

/** Move a closing delimiter past the next word after a pending space. */
export function continueTypingStyle(snapshot, previous, at, text, marks) {
  const { source, format } = snapshot;
  if (!isMarkdownFamily(format) || !typingStyleField(previous) ||
      !marks.length || !sameMarks(previous.marks, marks) ||
      /[\p{Cs}\r\n]/u.test(text) || /^\s|\s$/.test(text)) return null;
  const start = previous.to;
  let end = start;
  for (const extent of [...previous.extents].reverse()) {
    if (extent.bodyTo !== end) return null;
    end = extent.to;
  }
  const gap = source.slice(end, at);
  if (!/^[ \t]+$/.test(gap)) return null;

  const body = gap + spellInsertion(format, text, marks);
  const caret = start + body.length;
  const insert = body + source.slice(start, end);
  const next = source.slice(0, start) + insert + source.slice(at);
  const fresh = parseDocument(next, format, { caret });
  const typed = signature(fresh.fields, start, caret);
  if (typed.length !== 1 || typed[0].start !== 0 || typed[0].end !== body.length ||
      typed[0].text !== gap + text || typed[0].kind !== previous.kind || !sameMarks(typed[0].marks, marks) ||
      signature(fresh.fields, caret, start + insert.length).length ||
      JSON.stringify(signature(fresh.fields, 0, start)) !== JSON.stringify(signature(snapshot.fields, 0, start)) ||
      JSON.stringify(signature(fresh.fields, start + insert.length, next.length)) !==
        JSON.stringify(signature(snapshot.fields, at, source.length))) return null;
  return { source: next, changes: [{ from: start, to: at, expected: source.slice(start, at), insert }], caret };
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
