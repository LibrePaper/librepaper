import { parseDocument } from "../prosemirror-v2/parse.js";
import { planMarkRange } from "../prosemirror-v2/mark-range.js";
import { planHeading, maxHeadingLevel } from "../prosemirror-v2/headings.js";
import { planList } from "../prosemirror-v2/lists.js";
import { compileSourceEdits } from "../source-edits.js";

const marks = { bold: "strong", italic: "em", superscript: "superscript", subscript: "subscript" };
const tags = { strong: "strong", em: "em", sup: "superscript", sub: "subscript" };

// The visible projection supplies toolbar state without parsing the source
// on each selection change. Only explicit commands invoke native planners.
export function toolbarState({ selection, doc }, format) {
  const { $from, from, to, empty } = selection;
  const activeMarks = [], mixedMarks = [];
  const spans = [];
  if (empty) spans.push($from.marks());
  else doc.nodesBetween(from, to, node => { if (node.isText) spans.push(node.marks); });
  for (const [tag, name] of Object.entries(tags)) {
    const count = spans.filter(list => list.some(m => m.type.name === tag)).length;
    if (count) (count === spans.length ? activeMarks : mixedMarks).push(name);
  }
  const level = Number(/^h([1-6])$/.exec($from.parent.type.name)?.[1] || 0);
  return { activeMarks, mixedMarks, maxHeading: format === "html" ? 0 : maxHeadingLevel(format),
    level: level && (format === "typst" || format === "latex") ? Math.max(1, level - 1) : level };
}

function htmlMark(source, from, to, mark) {
  const tag = Object.keys(tags).find(key => tags[key] === mark);
  if (!tag) return null;
  const open = "<" + tag + ">", close = "</" + tag + ">";
  const remove = source.slice(from - open.length, from) === open && source.startsWith(close, to);
  const changes = remove ? [
    { from: from - open.length, to: from, expected: open, insert: "" },
    { from: to, to: to + close.length, expected: close, insert: "" },
  ] : [
    { from, to: from, expected: "", insert: open },
    { from: to, to, expected: "", insert: close },
  ];
  return { changes, caret: to + (remove ? -open.length : open.length) };
}

export function formatPlan(source, format, range, selection, name) {
  const { anchor, head } = range;
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  const mark = marks[name];
  // Formatting must never span a generated object or hidden source delimiter.
  const visible = selection.$from.doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
  if (!selection.$from.sameParent(selection.$to) || source.slice(from, to) !== visible) return null;
  const snapshot = format === "html" ? null : parseDocument(source, format);
  let plan;
  if (mark) {
    if (!visible.trim()) return null;
    if (!snapshot) plan = htmlMark(source, from, to, mark);
    else {
      const field = snapshot.fields.find(f => f.from <= from && f.to >= to);
      if (!field) return null;
      plan = planMarkRange(snapshot, [{ id: field.id, from: from - field.from, to: to - field.from }], mark);
    }
  } else if (snapshot && (name === "bullet" || name === "ordered")) plan = planList(snapshot, range, name);
  else if (snapshot && (name === "paragraph" || /^h[1-6]$/.test(name)))
    plan = planHeading(snapshot, range, name === "paragraph" ? 0 : Number(name.slice(1)));
  if (!plan) return null;
  const compiled = compileSourceEdits(source, plan.changes);
  if (!compiled || (plan.source != null && compiled.source !== plan.source)) return null;
  let caret = plan.caret;
  if (typeof caret === "number") {
    const start = caret - visible.length;
    caret = anchor < head ? { anchor: start, head: caret } : { anchor: caret, head: start };
  }
  return { ...compiled, caret };
}
