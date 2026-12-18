import { planStyledPaste, planStyleExit } from "./clipboard.js";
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

/** Type with the desired styles at one native source position. */
export function planTypingStyle(snapshot, field, at, text, names) {
  const { source, format } = snapshot;
  if (!typingStyleField(field) || !snapshot.fields.includes(field) ||
      !Number.isInteger(at) || at < field.from || at > field.to ||
      field.value != null && at !== field.from && at !== field.to ||
      typeof text !== "string" || !text || /[\r\n]/.test(text) ||
      !Array.isArray(names) || names.some(mark => !styleDelimiter(format, mark)) ||
      names.filter(scriptMark).length > 1) return null;

  const desired = styleMarks.filter(mark => names.includes(mark));
  const local = at - field.from;
  if (sameMarks(field.marks, desired)) return planEdit(snapshot, { kind: "replace", id: field.id, from: local, to: local, text });
  if (!field.marks.length && desired.every(mark => mark === "strong" || mark === "em")) {
    const plan = planStyledPaste(snapshot, field, local, local, [{ text, marks: desired }], { insideLastMark: true });
    if (plan) return plan;
  }
  if (!desired.length && at === field.to) {
    const plan = planStyleExit(snapshot, field, text);
    if (plan) return plan;
  }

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

  const plain = planEdit(snapshot, { kind: "replace", id: field.id, from: local, to: local, text });
  const change = plain?.changes[0];
  if (plain?.changes.length !== 1 || change.from !== at || change.to !== at) return null;

  const added = desired.filter(mark => !retained.some(extent => extent.mark === mark));
  const markdown = format === "markdown" || format === "quarto";
  const primary = added.map(mark => styleDelimiter(format, mark));
  const variants = [primary];
  if (markdown && added.includes("em")) variants.push(primary.map((pair, index) => added[index] === "em" ? ["_", "_"] : pair));
  if (format === "typst" && added.some(mark => mark === "em" || mark === "strong")) {
    variants.push(primary.map((pair, index) => added[index] === "em" ? ["#emph[", "]"] : added[index] === "strong" ? ["#strong[", "]"] : pair));
  }
  const before = JSON.stringify(signature(snapshot.fields, 0, start));
  const after = JSON.stringify(signature(snapshot.fields, start, source.length));
  for (const delimiters of variants) {
    const open = leave + delimiters.map(pair => pair[0]).join("");
    const close = [...delimiters].reverse().map(pair => pair[1]).join("") + resume;
    const insert = open + change.insert + close;
    const next = source.slice(0, start) + insert + source.slice(start);
    const fresh = parseDocument(next, format);
    const caret = start + open.length + change.insert.length;
    const typed = signature(fresh.fields, start + open.length, caret);
    if (typed.length !== 1 || typed[0].kind !== field.kind || typed[0].text !== text || !sameMarks(typed[0].marks, desired)) continue;
    if (signature(fresh.fields, start, start + open.length).length || signature(fresh.fields, caret, start + insert.length).length) continue;
    if (JSON.stringify(signature(fresh.fields, 0, start)) !== before ||
        JSON.stringify(signature(fresh.fields, start + insert.length, next.length)) !== after) continue;
    return { source: next, changes: [{ from: start, to: start, expected: "", insert }], caret };
  }
  return null;
}
