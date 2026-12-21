import { parseDocument } from "../prosemirror-v2/parse.js";
import { htmlFormat } from "./html-format.js";
import { markFormat } from "./marks.js";
import { latexHeadingStart, latexHeadingPrefix } from "../prosemirror-v2/latex.js";
import { planHeading, maxHeadingLevel } from "../prosemirror-v2/headings.js";
import { planList } from "../prosemirror-v2/lists.js";
import { compileSourceEdits } from "../source-edits.js";

const marks = new Set(["bold", "italic", "superscript", "subscript"]);
const tags = { strong: "strong", em: "em", sup: "superscript", sub: "subscript" };

// The visible projection supplies toolbar state without parsing the source
// on each selection change. Only explicit commands invoke native planners.
export function toolbarState({ selection, doc, storedMarks }, format, source, head) {
  const { $from, from, to, empty } = selection;
  const activeMarks = [], mixedMarks = [];
  const spans = [];
  if (empty) spans.push(storedMarks ?? $from.marks());
  else doc.nodesBetween(from, to, node => { if (node.isText) spans.push(node.marks); });
  for (const [tag, name] of Object.entries(tags)) {
    const count = spans.filter(list => list.some(m => m.type.name === tag)).length;
    if (count) (count === spans.length ? activeMarks : mixedMarks).push(name);
  }
  let level = Number(/^h([1-6])$/.exec($from.parent.type.name)?.[1] || 0);
  // A compiler may reserve h1 for the title or clamp deeper levels to h6.
  if (level && $from.parent.content.size && (format === "typst" || format === "latex")) {
    const line = source.slice(source.lastIndexOf("\n", head - 1) + 1, head).trimStart();
    const native = format === "typst" ? /^(=+)[ \t]/.exec(line)?.[1].length : latexHeadingStart(line)?.level;
    level = native ?? Math.max(1, level - 1);
  }
  return { activeMarks, mixedMarks, maxHeading: maxHeadingLevel(format), level };
}

export function formatPlan(source, format, range, selection, name) {
  const { anchor, head } = range;
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  // Inline edits need contiguous literal text. Native block planners edit
  // only the envelope, so formatted text and paragraph gaps can stay intact.
  if (marks.has(name)) {
    const visible = selection.$from.doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
    if (!selection.$from.sameParent(selection.$to) || source.slice(from, to) !== visible || !visible.trim()) return null;
  }
  let plan;
  if (format === "html") plan = htmlFormat(source, range, name);
  else if (marks.has(name)) plan = markFormat(source, format, range, selection, name);
  else {
    const snapshot = parseDocument(source, format, { caret: head });
    if (name === "bullet" || name === "ordered") plan = listFormat(snapshot, range, name);
    else if (name === "paragraph" || /^h[1-6]$/.test(name))
      plan = planHeading(snapshot, range, name === "paragraph" ? 0 : Number(name.slice(1)));
  }
  if (!plan) return null;
  const compiled = compileSourceEdits(source, plan.changes);
  if (!compiled || (plan.source != null && compiled.source !== plan.source)) return null;
  return { ...compiled, caret: plan.caret };
}

// For a switch between list kinds, reuse the native planner's reversible
// unwrap proof and replace only the markers it owns in one transaction.
function listFormat(snapshot, range, kind) {
  const direct = planList(snapshot, range, kind);
  if (direct) return direct;
  const plain = planList(snapshot, range, kind === "ordered" ? "bullet" : "ordered");
  if (!plain || plain.changes.some(change => change.insert.trim())) return null;
  const next = planList(parseDocument(plain.source, snapshot.format), plain.caret, kind);
  if (!next || next.changes.length !== plain.changes.length) return null;
  const changes = plain.changes.map((change, index) => ({ ...change, insert: next.changes[index].insert }));
  return { ...next, changes };
}

// Empty blocks created by Enter are local until there is compiler-visible
// text. Show the style immediately, but write its delimiters on first input.
export function pendingHeading(view, format, source, at, name) {
  const { selection, tr, schema, storedMarks } = view.state;
  const { $head } = selection;
  const level = name === "paragraph" ? 0 : Number(/^h([1-6])$/.exec(name)?.[1]);
  if (!selection.empty || $head.depth !== 1 || $head.parent.content.size ||
      !Number.isInteger(level) || level > maxHeadingLevel(format) || !blankBlock(format, source, at)) return false;
  tr.setBlockType($head.pos, $head.pos, schema.nodes[level ? name : "p"]);
  view.updateState(view.state.apply(tr.setStoredMarks(storedMarks)));
  view.focus();
  return true;
}

function blankBlock(format, source, at) {
  if (format === "html") return source.slice(at - 3, at + 4) === "<p></p>";
  return (!at || source[at - 1] === "\n") && (at === source.length || /[\r\n]/.test(source[at]));
}

export function headingEnvelope(format, source, at, text, level) {
  if (!Number.isInteger(level) || level < 1 || level > maxHeadingLevel(format) || !blankBlock(format, source, at)) return null;
  if (format === "html") return { start: at - 3, end: at + 4, insert: `<h${level}>${text}</h${level}>`, prefix: 4 };
  const open = format === "latex" ? latexHeadingPrefix(level) : (format === "typst" ? "=" : "#").repeat(level) + " ";
  return { start: at, insert: open + text + (format === "latex" ? "}" : ""), prefix: open.length };
}
