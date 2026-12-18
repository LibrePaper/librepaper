import { scanNestedMarkWrappers } from "../prosemirror-shared/inline-scanner.js";
import { commandTakesNext } from "./command-follower.js";
import { controlWordGap } from "./latex-control-word.js";
import { inScript, isTypstEscape } from "./typst-script-escapes.js";

/**
 * An atom's source without the bold ("strong") or italic ("em") wrapper that spans all of it,
 * looking through the other one. Null when there is no such wrapper.
 */
export function withoutStyle(source, style, format) {
  const wrapper = scanNestedMarkWrappers(source, format).find(item =>
    item.from === 0 && item.to === source.length && ["strong", "em"].includes(item.markType));
  if (!wrapper) return null;
  const inner = source.slice(wrapper.contentFrom, wrapper.contentTo);
  const rest = withoutStyle(inner, style, format);
  if (wrapper.markType === style) return rest ?? inner;
  return rest == null ? null : wrapper.open + rest + wrapper.close;
}

// Only escapes and bracketed styles: a bare command could take in the text after it, or restyle it.
// A Typst list, heading or term marker would start a block.
const standsAlone = (source, format) => source !== "" && (format === "latex"
  ? !source.replace(/\\[^A-Za-z]/g, "").replace(/\\(?:text[a-z]+|emph|underline)\{/g, "").includes("\\")
  : !/^(?:[-+/]|=+|\d+\.)\s/.test(source) && !/[#@]/.test(source.replace(/\\./g, "").replace(/#(?:super|sub|strong|emph|underline|strike|highlight|smallcaps)\[/g, "")));

// Typst would read the next text as more of a call that ends the source.
const joinsNext = (source, next, format) => format === "typst" && source.endsWith("]") &&
  Boolean(next?.isText) && /^(?:[(\[;]|\.[A-Za-z_])/.test(next.text);

// The source before the atom must not take in what the wrapper kept apart: `#n*(5)*`, `\noindent\textbf{Up}`.
function joinsPrevious($pos, source, format) {
  const previous = $pos.nodeBefore;
  const before = previous ? previous.text || previous.attrs.raw || previous.attrs.value || ""
    : ($pos.depth > 1 && $pos.node(-1).attrs.marker || "") + ($pos.parent.attrs.leading || "");
  if (format === "latex") return controlWordGap(before, source) !== "";
  return Boolean(previous) && !previous.isText && !isTypstEscape(previous) && !/\s$/.test(before) && /^[\p{L}\p{N}_\-(\[.;]/u.test(source);
}

// Without the wrapper, a script at its end would take the next text: `*0.5#super[a]*(b)`.
function scriptTakesNext({ nodeBefore, nodeAfter }, type, format) {
  const closed = nodeBefore.marks.filter(mark => !mark.isInSet(nodeAfter?.marks || []));
  return closed.length > 0 && !type.isInSet(nodeBefore.marks) && closed.every(mark => mark.attrs.sourceClose === "]") &&
    nodeAfter?.marks.every(mark => mark.isInSet(nodeBefore.marks)) && joinsNext("]", nodeAfter, format);
}

// Typst lets a marker stand between these letters. The parser here knows that for `*` only, not for `_`.
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// Whether the source at this edge of a node is a letter or digit, not the token of a wrapper that ends there.
const wordAt = (node, other, type, index) => Boolean(node?.isText) && /[\p{L}\p{N}]/u.test([...node.text].at(index)) &&
  !(type.name === "strong" && unspaced.test([...node.text].at(index))) &&
  node.marks.every(mark => mark.type === type || mark.isInSet(other?.marks || []));

/**
 * In a Typst paragraph with a script, give each changed run of the style one wrapper, as two would meet in `**`.
 * A paragraph where a marker would not be read as one, `*` within a word or `_` right beside one, gets its old
 * marks back. False when no change is left.
 */
function settleBesideScript(tr, type) {
  for (const { $from, $to } of tr.selection.ranges) tr.doc.nodesBetween($from.pos, $to.pos, (block, pos) => {
    if (!block.inlineContent) return;
    const runs = [];
    let reads = true;
    if (block.content.content.some(inScript)) block.forEach((node, offset) => {
      const mark = type.isInSet(node.marks), from = pos + 1 + offset;
      if (mark && runs.at(-1)?.to === from) { runs.at(-1).to += node.nodeSize; runs.at(-1).marks.push(mark); }
      else if (mark) runs.push({ from, to: from + node.nodeSize, marks: [mark] });
    });
    for (const { from, to, marks } of runs) {
      if (to < $from.pos || from > $to.pos) continue;
      const mark = marks.find(item => item.attrs.sourceOpen) ?? marks[0];
      if (marks.some(item => !item.eq(mark))) tr.addMark(from, to, mark);
      if (!/^[*_]?$/.test(mark.attrs.sourceOpen)) continue;
      const [, before, text, after] = /^(\s*)([^]*?)(\s*)$/.exec(tr.doc.textBetween(from, to, "", "\ufffc"));
      if (before) tr.removeMark(from, from + before.length, type);
      if (after && text) tr.removeMark(to - after.length, to, type);
      if (!text) continue;
      const $open = tr.doc.resolve(from + before.length), $close = tr.doc.resolve(to - after.length);
      for (const [outside, inside, last] of [[$open.nodeBefore, $open.nodeAfter, -1], [$close.nodeAfter, $close.nodeBefore, 0]]) {
        if (wordAt(outside, inside, type, last) && (type.name === "em" || wordAt(inside, outside, type, -1 - last))) reads = false;
      }
    }
    if (!reads) {
      tr.removeMark(pos + 1, pos + 1 + block.content.size, type);
      tr.before.nodeAt(pos).forEach((node, offset) => {
        const mark = type.isInSet(node.marks);
        if (mark) tr.addMark(pos + 1 + offset, pos + 1 + offset + node.nodeSize, mark);
      });
    }
    return false;
  });
  return !tr.doc.eq(tr.before);
}

/**
 * Bold or italic for a selection that may hold atoms whose own source is already that wrapper.
 * The mark cannot show on them, so `toggle` would wrap them again. Remove the wrapper instead.
 * A wrapper stays when its content cannot stand alone, or a command before it would take it in: `#n*(5)*`.
 * A paragraph with a Typst script stays as it is when the style could not be written there.
 */
export const toggleStyle = (type, format, toggle) => (state, dispatch, view) => {
  if ((format !== "latex" && format !== "typst") || state.selection.empty) return toggle(state, dispatch, view);
  const send = dispatch && (made => { if (format !== "typst" || settleBesideScript(made, type)) dispatch(made); });
  const { ranges } = state.selection, tr = state.tr, plain = state.tr, runs = [];
  let found = false;
  for (const { $from, $to } of ranges) {
    state.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent, index) => {
      const mark = type.isInSet(node.marks), last = runs.at(-1);
      if (mark && last?.to === pos && mark.eq(last.mark)) last.to += node.nodeSize;
      else if (mark) runs.push({ from: pos, to: pos + node.nodeSize, mark });
      const value = node.type.name === "raw_inline" ? withoutStyle(node.attrs.value, type.name, format) : null;
      if (value == null) return;
      found = true;
      if (standsAlone(value, format) && !joinsPrevious(state.doc.resolve(pos), value, format) &&
          !joinsNext(value, parent.maybeChild(index + 1), format)) tr.replaceWith(pos, pos + node.nodeSize, node.type.create({ ...node.attrs, value }, null, node.marks));
    });
    plain.removeMark($from.pos, $to.pos, type);
  }
  const kept = runs.filter(run => commandTakesNext(plain.doc, run.from, run.from, format) ||
    scriptTakesNext(plain.doc.resolve(run.to), type, format));
  if (!found && !kept.length) return toggle(state, send, view);
  for (const { $from, $to } of ranges) {
    let at = $from.pos;
    for (const run of kept) if (run.to > at && run.from < $to.pos) {
      if (run.from > at) tr.removeMark(at, run.from, type);
      at = run.to;
    }
    if (at < $to.pos) tr.removeMark(at, $to.pos, type);
  }
  if (tr.docChanged) send?.(tr.setMeta("styleUnwrapped", true).scrollIntoView());
  return true;
};
