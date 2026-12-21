import { parseDocument } from "../prosemirror-v2/parse.js";
import { planMarkRange } from "../prosemirror-v2/mark-range.js";
import { styleDelimiter, styleExtents } from "../prosemirror-shared/styles.js";
import { edge } from "../prosemirror-shared/graphemes.js";
import { compileSourceEdits } from "../source-edits.js";

const marks = { bold: "strong", italic: "em", superscript: "superscript", subscript: "subscript", underline: "underline" };

const wrappers = {
  underline: {
    markdown: ["<u>", "</u>"], quarto: ["<u>", "</u>"], html: ["<u>", "</u>"],
    latex: ["\\underline{", "}"], typst: ["#underline[", "]"], org: ["_", "_"],
  },
  code: {
    markdown: ["`", "`"], quarto: ["`", "`"], html: ["<code>", "</code>"],
    latex: ["\\texttt{", "}"], typst: ["`", "`"], org: ["~", "~"],
  },
  inlineMath: {
    markdown: ["$", "$"], quarto: ["$", "$"], html: ["<span class=\"math inline\">\\(", "\\)</span>"],
    latex: ["\\(", "\\)"], typst: ["$", "$"], org: ["$", "$"],
  },
};

function wrappedPlan(source, format, from, to, text, kind) {
  const pair = wrappers[kind]?.[format];
  if (!pair || !edge(source, from) || !edge(source, to) || !text || text.trim() !== text || /[\r\n]/.test(text) || source.slice(from, to) !== text) return null;
  if (kind === "code" && (text.includes("`") || format === "org" && text.includes("~"))) return null;
  if (kind === "inlineMath" && /[$\\]/.test(text)) return null;
  const [open, close] = pair;
  const existing = source.slice(from - open.length, from) === open && source.slice(to, to + close.length) === close;
  const changes = existing
    ? [{ from: from - open.length, to: from, insert: "", expected: open }, { from: to, to: to + close.length, insert: "", expected: close }]
    : [{ from, to: from, insert: open, expected: "" }, { from: to, to, insert: close, expected: "" }];
  const selectionFrom = existing ? from - open.length : from + open.length;
  const selectionTo = existing ? to - open.length : selectionFrom + text.length;
  return { changes, selectionFrom, selectionTo };
}

export function codeFormat(source, format, range, selection) {
  const { anchor, head } = range, from = Math.min(anchor, head), to = Math.max(anchor, head);
  const text = selection.$from.doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
  if (!selection.$from.sameParent(selection.$to) || text.includes("\ufffc")) return null;
  const plan = wrappedPlan(source, format, from, to, text, "code");
  return plan && { ...plan, caret: { anchor: anchor <= head ? plan.selectionFrom : plan.selectionTo,
    head: anchor <= head ? plan.selectionTo : plan.selectionFrom } };
}

export function inlineMathFormat(source, format, range, selection) {
  const { anchor, head } = range, from = Math.min(anchor, head), to = Math.max(anchor, head);
  const text = selection.$from.doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
  if (!selection.$from.sameParent(selection.$to) || text.includes("\ufffc")) return null;
  const plan = wrappedPlan(source, format, from, to, text, "inlineMath");
  return plan && { ...plan, caret: { anchor: anchor <= head ? plan.selectionFrom : plan.selectionTo,
    head: anchor <= head ? plan.selectionTo : plan.selectionFrom } };
}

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

function spanBounds(spans) {
  const bounds = [];
  for (const { from, to } of spans) {
    const last = bounds.at(-1);
    if (last && from === last.to) last.to = to;
    else bounds.push({ from, to });
  }
  return bounds;
}

export function markFormat(source, format, range, selection, name) {
  const mark = marks[name];
  const { anchor, head, markSpans } = range;
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  // The surface already verified every leaf in a Typst mark selection.
  // Let PM read the collapsed space atom's own text for the comparison.
  const leafText = format === "typst" && markSpans ? undefined : "\ufffc";
  const visible = selection.$from.doc.textBetween(selection.from, selection.to, "\n", leafText);
  if (name === "underline" && !styleDelimiter(format, "underline")) {
    if (!selection.$from.sameParent(selection.$to) || visible.includes("\ufffc")) return null;
    const custom = wrappedPlan(source, format, from, to, visible, "underline");
    if (!custom) return null;
    const compiled = compileSourceEdits(source, custom.changes);
    return compiled && { ...compiled, caret: anchor <= head
      ? { anchor: custom.selectionFrom, head: custom.selectionTo }
      : { anchor: custom.selectionTo, head: custom.selectionFrom } };
  }
  if (!mark || !visible.trim() || !selection.$from.sameParent(selection.$to) ||
      visible.includes("\ufffc") || !edge(source, from) || !edge(source, to)) return null;

  // v2 treats authored HTML as opaque, including the rest of a line
  // beginning with a tag. Keep the script delimiters' width and punctuation
  // boundaries in the planner, then validate its edits on the original.
  const plannerSource = text => format === "markdown"
    ? text.replace(/<\/?su[bp]>/g, tag => ";".repeat(tag.length)) : text;
  const snapshot = parseDocument(plannerSource(source), format);
  const fields = snapshot.fields.filter(f => f.from < to && f.to > from);
  if (!fields.length || fields[0].from > from || fields.at(-1).to < to ||
      fields.some(f => f.marks.includes("code") || f.value != null)) return null;

  // Only skip delimiters that the parser owns. Reject links, comments,
  // drawings and any other hidden bytes between the selected fields.
  const delimiters = new Map();
  for (const f of fields) for (const e of styleExtents(f)) {
    delimiters.set(e.from, e.bodyFrom);
    delimiters.set(e.bodyTo, e.to);
  }
  const pieces = [], authoredSpans = [];
  let at = from, text = "";
  for (const f of fields) {
    const start = Math.max(from, f.from), end = Math.min(to, f.to);
    while (at < start && delimiters.get(at) > at) at = delimiters.get(at);
    if (at !== start || start >= end) return null;
    text += source.slice(start, end);
    pieces.push({ id: f.id, from: start - f.from, to: end - f.from });
    authoredSpans.push({ from: start, to: end });
    at = end;
  }
  // Compare compiler-backed selections with the planner fields at their
  // actual source positions, including spaces beside inline delimiters.
  if ((format === "typst" || format === "quarto") && markSpans &&
      JSON.stringify(spanBounds(markSpans)) !== JSON.stringify(spanBounds(authoredSpans))) return null;
  if (format === "typst" && markSpans) {
    // Only a proven collapsed space may differ from the selected text.
    text = markSpans.map(({ from, to, markSpace }) => {
      const raw = source.slice(from, to);
      return markSpace && /^ {2,}$/.test(raw) ? " " : raw;
    }).join("");
  }
  if (text !== visible) return null;
  const script = format === "markdown" && (mark === "superscript" || mark === "subscript");
  if (script && pieces.length > 1) return null;
  const plan = script ? markdownScript(source, from, to, mark === "superscript" ? "sup" : "sub")
    : planMarkRange(snapshot, pieces, mark);
  if (!plan) return null;
  const compiled = compileSourceEdits(source, plan.changes);
  if (!compiled || ("source" in plan && plannerSource(compiled.source) !== plan.source)) return null;
  const end = plan.caret;
  const start = from + plan.changes.reduce((delta, c) =>
    c.to <= from ? delta + c.insert.length - c.expected.length : delta, 0);
  return { ...compiled, caret: anchor < head ? { anchor: start, head: end } : { anchor: end, head: start } };
}
