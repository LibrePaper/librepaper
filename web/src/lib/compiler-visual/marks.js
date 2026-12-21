import { parseDocument } from "../prosemirror-v2/parse.js";
import { planMarkRange } from "../prosemirror-v2/mark-range.js";
import { edge } from "../prosemirror-v2/graphemes.js";
import { compileSourceEdits } from "../source-edits.js";

const marks = { bold: "strong", italic: "em", superscript: "superscript", subscript: "subscript" };

// The ordinary Comrak profile accepts inline HTML. The ^ and ~ script
// extensions are only enabled in the Quarto profile.
function markdownScript(source, from, to, tag) {
  const previous = ["sup", "sub"].find(t => source.slice(from - 5, from) === "<" + t + ">" &&
    source.startsWith("</" + t + ">", to));
  const start = previous ? from - 5 : from, end = previous ? to + 6 : to;
  const open = previous === tag ? "" : "<" + tag + ">";
  const close = previous === tag ? "" : "</" + tag + ">";
  return { caret: start + open.length + to - from, changes: [
    { from: start, to: from, insert: open, expected: source.slice(start, from) },
    { from: to, to: end, insert: close, expected: source.slice(to, end) },
  ] };
}

export function markFormat(source, format, range, selection, name) {
  const mark = marks[name];
  const { anchor, head } = range;
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  const visible = selection.$from.doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
  if (!mark || !visible.trim() || !selection.$from.sameParent(selection.$to) ||
      source.slice(from, to) !== visible || !edge(source, from) || !edge(source, to)) return null;

  // v2 treats authored HTML as opaque, including the rest of a line
  // beginning with a tag. Keep the script delimiters' width and punctuation
  // boundaries in the planner, then validate its edits on the original.
  const plannerSource = text => format === "markdown"
    ? text.replace(/<\/?su[bp]>/g, tag => ";".repeat(tag.length)) : text;
  const snapshot = parseDocument(plannerSource(source), format);
  const field = snapshot.fields.find(f => f.from <= from && f.to >= to);
  if (!field || field.marks.includes("code")) return null;
  const script = format === "markdown" && (mark === "superscript" || mark === "subscript");
  const plan = script ? markdownScript(source, from, to, mark === "superscript" ? "sup" : "sub")
    : planMarkRange(snapshot, [{ id: field.id, from: from - field.from, to: to - field.from }], mark);
  if (!plan) return null;
  const compiled = compileSourceEdits(source, plan.changes);
  if (!compiled || ("source" in plan && plannerSource(compiled.source) !== plan.source)) return null;
  const end = plan.caret, start = end - visible.length;
  return { ...compiled, caret: anchor < head ? { anchor: start, head: end } : { anchor: end, head: start } };
}
