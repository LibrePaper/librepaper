import { scanNestedMarkWrappers } from "./inline-scanner.js";
import { commandTakesNext } from "./command-follower.js";
import { controlWordGap } from "./latex-control-word.js";
import { isTypstEscape } from "./typst-script-escapes.js";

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

/**
 * Bold or italic for a selection that may hold atoms whose own source is already that wrapper.
 * The mark cannot show on them, so `toggle` would wrap them again. Remove the wrapper instead.
 * A wrapper stays when its content cannot stand alone, or a command before it would take it in: `#n*(5)*`.
 */
export const toggleStyle = (type, format, toggle) => (state, dispatch, view) => {
  if ((format !== "latex" && format !== "typst") || state.selection.empty) return toggle(state, dispatch, view);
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
  const kept = runs.filter(run => commandTakesNext(plain.doc, run.from, run.from, format));
  if (!found && !kept.length) return toggle(state, dispatch, view);
  for (const { $from, $to } of ranges) {
    let at = $from.pos;
    for (const run of kept) if (run.to > at && run.from < $to.pos) {
      if (run.from > at) tr.removeMark(at, run.from, type);
      at = run.to;
    }
    if (at < $to.pos) tr.removeMark(at, $to.pos, type);
  }
  if (tr.docChanged) dispatch?.(tr.setMeta("styleUnwrapped", true).scrollIntoView());
  return true;
};
