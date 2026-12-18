import { nativeDivBodyBounds } from "./markdown-native-div.js";
import { blankEnd, fingerprint, isBlankText, joinBlocks, nativeNewline, pairCommittedChildren, refreshOriginal } from "../prosemirror-shared/native.js";

// A conditional Quarto div can lose its only block, for instance an include. It stays a container with
// one empty paragraph that owns the whole blank body, so the user can type there again.

const CONDITIONAL = /^quarto-content-(?:visible|hidden)$/;
export const isEmptyDiv = (environment, body) => CONDITIONAL.test(environment) && isBlankText(body);
const lineStarts = body => [0, ...[...body.matchAll(/\n/g)].map(match => match.index + 1)];
/** The middle line, so that text typed there keeps blank lines on both sides. */
const caretIn = body => {
  const starts = lineStarts(body);
  return starts[(starts.length - 1) >> 1];
};
/** Whether a live node is a conditional div with only an empty paragraph. Spaces are no text. Each letter typed in a div asks this. */
export const holdsNothing = node => node.type.name === "container" && CONDITIONAL.test(node.attrs.environment) && node.childCount === 1 &&
  node.firstChild.type.name === "paragraph" && node.firstChild.childCount < 2 && (!node.firstChild.childCount || isBlankText(node.firstChild.firstChild.text ?? "\ufffc"));
/** The depth of the empty div that `$pos` is in, or 0. */
export function emptyDivDepth($pos) {
  const depth = $pos.parent.isTextblock ? $pos.depth - 1 : $pos.depth;
  return depth > 0 && holdsNothing($pos.node(depth)) ? depth : 0;
}
/** Whether an edit reaches an empty div, in it or across one of its ends. */
export const touchesEmptyDiv = transactions => transactions.some(tr => tr.steps.some((step, index) => {
  let found = false;
  if (Number.isInteger(step.from)) tr.docs[index].nodesBetween(step.from, step.to, node => {
    found ||= holdsNothing(node);
    return !found;
  });
  return found;
}));

export function emptyDivParagraph(body, at = caretIn(body), text = "") {
  const paragraph = {
    type: "paragraph",
    attrs: { raw: body, format: "quarto", leading: body.slice(0, at), trailing: body.slice(at + text.length) },
    ...(text ? { content: [{ type: "text", text }] } : {}),
  };
  paragraph.attrs.original = fingerprint(paragraph);
  return paragraph;
}

/** A blank body with its first content in it. The closing fence needs its own line. */
export function fillEmptyDiv(body, blocks, renderBlock, newline) {
  const rendered = joinBlocks(renderBlock, blocks, "quarto", newline);
  // The div's own paragraph already has the blank body around its text.
  if (blocks.length === 1 && blocks[0].type === "paragraph" && blocks[0].attrs.raw === body) {
    return isBlankText(rendered) || /\n[ \t]*$/.test(rendered) ? rendered : rendered + newline;
  }
  // Only whole blank lines go: the space after the marker of an empty item has to stay.
  const at = caretIn(body), text = rendered.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
  return body.slice(0, at) + text + (body.slice(at) || (text && newline));
}

/** The splice for a deleted empty div: its lines, and the blank lines on one side. */
export function emptyDivDeletion({ before, source, map, transactions }) {
  const step = transactions.length === 1 && transactions[0].steps.length === 1 ? transactions[0].steps[0] : null;
  // A step with a gap keeps the paragraph.
  if (!step?.slice || step.slice.size || "gapFrom" in step) return null;
  const node = before.doc.nodeAt(step.from);
  if (!node || !holdsNothing(node) || step.to !== step.from + node.nodeSize) return null;
  const caret = map.toSource(step.from + 2, 1);
  if (!Number.isInteger(caret)) return null;
  const open = /(?:^|\n)([ \t]*:{3,}[^\n]*\n[ \t\r\n]*)$/.exec(source.slice(0, caret));
  const close = /^[ \t\r\n]*:{3,}(?:[ \t]*(?:\r?\n|$))+/.exec(source.slice(caret));
  if (!open || !close) return null;
  let from = caret - open[1].length;
  const to = caret + close[0].length, left = source.slice(0, from), atEnd = to === source.length;
  if (atEnd) from -= blankEnd(left).length;
  const separated = atEnd ? !from : !left || /(?:^|\n)[ \t]*\r?\n$/.test(left);
  return [{ from, to, expected: source.slice(from, to), insert: separated ? "" : nativeNewline(source) }];
}

/**
 * A fresh parse cannot know which blank line held the removed text, or that the user typed only spaces
 * there. The committed view does, so give the parsed paragraph the same place and spaces.
 */
export function placeEmptyDivs(node, live) {
  let changed = false;
  pairCommittedChildren(node, live, (child, shown) => {
    if (child.type !== "container") return;
    const { environment, raw, bodyStart, bodyEnd } = child.attrs;
    if (!CONDITIONAL.test(environment) || !isBlankText(raw.slice(bodyStart, bodyEnd))) {
      changed = placeEmptyDivs(child, shown) || changed;
      return;
    }
    if (shown.attrs.environment !== environment || !holdsNothing(shown)) return;
    const { textContent: text, attrs: { leading } } = shown.firstChild, body = raw.slice(bodyStart, bodyEnd);
    const shownBody = String(shown.attrs.raw ?? "").slice(shown.attrs.bodyStart, shown.attrs.bodyEnd);
    const before = (isBlankText(shownBody) ? "" : nativeDivBodyBounds(shownBody).leading) + (leading || "");
    const at = body.startsWith(before + text) ? before.length : [caretIn(body), ...lineStarts(body)].find(start => body.startsWith(text, start));
    if (at == null) return;
    child.content = [emptyDivParagraph(body, at, text)];
    if (text) {
      refreshOriginal(child);
      changed = true;
    }
  });
  if (changed) refreshOriginal(node);
  return changed;
}
