import { supportedLatexCommands } from "../prosemirror-shared/inline-scanner.js";
import { scanStyleInline } from "./styles.js";

// Removing an emptied wrapper can put text after a command that would take it
// as an argument, a star or more of its name. Letters are handled elsewhere:
// LaTeX gets a terminator (latex-control-word.js), Typst a `;`.
// LaTeX looks past blanks for an argument, also after earlier arguments.
const latexCommand = /(?:^|[^\\])(?:\\\\)*\\(?!(?:item|noindent|hline)\s*$)(?:[A-Za-z@]+\*?|\\\*?)\s*$/;
const typstFollower = /^(?:[[({<;]|[.:-][\p{L}\p{N}_])/u;
// Typst itself ends a call at a blank, but scanUnknownInline reads `#foo (x)` as one atom.
const scannedFollower = /^[ \t]+(?:[[({<]|\.[A-Za-z_])/;
const sourceOf = node => node.isText ? node.text : String(node.attrs.raw ?? node.attrs.value ?? "");

/** Whether an atom's command may read more arguments. One the parser knows, such as `\underline{5\%}`, has them all. */
function takesArguments(source) {
  const name = /^\\([A-Za-z@]+)/.exec(source)?.[1];
  return name != null && !supportedLatexCommands.has(name) &&
    !scanStyleInline(source, "latex").some(span => span.from === 0 && span.to === source.length);
}

/** The sibling past any blank text, going by step from index, and the blanks passed. */
function pastBlanks(parent, node, index, step) {
  let gap = "";
  while (node?.isText && !node.text.trim()) {
    const next = parent.maybeChild(index + step);
    // A wrapper around the blanks alone separates what is on their two sides.
    if (node.marks.some(mark => !mark.isInSet(next?.marks || []))) break;
    gap = step < 0 ? node.text + gap : gap + node.text;
    node = next;
    index += step;
  }
  return { node, gap };
}

/** Whether deleting this inline range and its own wrappers would give a command the text after it. */
export function commandTakesNext(doc, from, to, format) {
  if (format !== "latex" && format !== "typst") return false;
  const $from = doc.resolve(from), $to = doc.resolve(to), { parent } = $from;
  if (!parent.inlineContent || !$from.sameParent($to)) return false;
  const left = pastBlanks(parent, $from.nodeBefore, $from.index() - ($from.textOffset ? 0 : 1), -1);
  const right = pastBlanks(parent, $to.nodeAfter, $to.index(), 1);
  const previous = left.node, next = right.node;
  if (!next) return false;
  // Wrappers around both neighbours do not separate them.
  const own = (node, other) => (node?.marks || []).filter(mark => !mark.isInSet(other?.marks || []));
  const opened = own(next, previous), closed = own(previous, next);
  const gap = left.gap + right.gap;
  if (format === "latex") {
    if (closed.length) return false;
    const follows = pattern => opened.length ? opened.some(mark => pattern.test(mark.attrs.sourceOpen || "")) : pattern.test(sourceOf(next));
    if (previous?.type.name === "raw_inline" && takesArguments(sourceOf(previous)) && follows(/^\s*[[{<]/)) return true;
    return previous?.type.name !== "literal" && follows(/^\s*[[{<*]/) &&
      latexCommand.test(previous ? sourceOf(previous) : parent.attrs.leading || "");
  }
  if (opened.length) return false;
  const follower = gap + sourceOf(next);
  if (closed.length) return closed.some(mark => mark.attrs.sourceOpen?.startsWith("#")) && typstFollower.test(follower);
  const call = previous && !previous.isText ? sourceOf(previous) : "";
  return /^[#@]/.test(call) && !call.endsWith(";") && (typstFollower.test(follower) ||
    previous.type.name === "raw_inline" && call.startsWith("#") && scannedFollower.test(follower));
}
