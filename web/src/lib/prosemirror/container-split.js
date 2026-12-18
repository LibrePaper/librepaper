import { exposeBlankParagraphs, padBlankParagraph } from "./blank-paragraphs.js";
import { parse } from "./core.js";
import { terminateControlWords } from "./latex-control-word.js";
import { extraExampleSize } from "./markdown-example-lists.js";
import { sameButReferences } from "./markdown-references.js";
import { applySourceChanges, escapeNativeText, escapeParagraphStart, nativeNewline, paragraphStartEscape } from "../prosemirror-shared/native.js";
import { withVideos } from "./quarto-plain-div.js";
import { exposeCommittedUrls } from "./typst-urls.js";

const declined = { reason: "paragraph-boundary-not-representable" };
const isParagraph = node => node.type.name === "paragraph";
const isHeading = node => node.type.name === "heading";

/** Descend to the one parent whose child list changed. `pos` is the old position of its first changed child. */
function changedSiblings(before, after) {
  let oldParent = before, newParent = after, pos = 0, quoteAt = null;
  for (;;) {
    const oldCount = oldParent.childCount, newCount = newParent.childCount, shared = Math.min(oldCount, newCount);
    let first = 0, last = 0;
    while (first < shared && oldParent.child(first).eq(newParent.child(first))) pos += oldParent.child(first++).nodeSize;
    while (last < shared - first && oldParent.child(oldCount - 1 - last).eq(newParent.child(newCount - 1 - last))) last++;
    const pick = (parent, count) => Array.from({ length: count - last - first }, (_, index) => parent.child(first + index));
    const removed = pick(oldParent, oldCount), added = pick(newParent, newCount);
    if (removed.length !== 1 || added.length !== 1 || removed[0].isTextblock || removed[0].isLeaf || !removed[0].sameMarkup(added[0])) {
      return { removed, added, pos, quoteAt, parent: oldParent,
        previous: first ? oldParent.child(first - 1) : null,
        following: first < oldCount ? oldParent.child(first) : null };
    }
    [oldParent] = removed;
    [newParent] = added;
    if (oldParent.type.name === "blockquote") quoteAt ??= pos;
    pos++;
  }
}

/** Block structure and inline sizes: what the position map needs to agree on with the live document. */
function shape(node, sizes = true) {
  if (node.inlineContent) {
    if (!sizes) return node.type.name;
    const last = node.lastChild;
    const hidden = last?.isText ? /[ \t]*$/.exec(last.text)[0].length : 0;
    return `${node.type.name}:${node.content.size - hidden + extraExampleSize(node)}`;
  }
  const children = [];
  node.forEach(child => children.push(shape(child, sizes)));
  return `${node.type.name}${node.attrs.environment || ""}(${children.join()})`;
}

/** Marks in source nesting order, outermost first. */
const wrappers = node => (node?.marks || []).map((mark, index) => ({ mark, order: mark.attrs.sourceOrder ?? index }))
  .sort((a, b) => a.order - b.order).map(item => item.mark);

function onlyReplace(transactions) {
  // The first text of a pending paragraph adds a transaction without steps.
  const steps = transactions.flatMap(tr => tr.steps || []), step = steps.length === 1 ? steps[0] : null;
  return step?.jsonID === "replace" ? step : null;
}

/** Whether every step stays within one textblock, so that no paragraph boundary can have moved. */
function inlineOnly(transactions) {
  return transactions.length > 0 && transactions.every(tr => tr.steps?.every((step, index) => {
    if (step.jsonID === "addMark" || step.jsonID === "removeMark") return true;
    if (step.jsonID !== "replace" || step.slice.openStart || step.slice.openEnd || step.slice.content.firstChild?.isBlock) return false;
    const $from = tr.docs[index].resolve(step.from);
    return $from.parent.inlineContent && step.to <= $from.end();
  }));
}

/**
 * Text typed at a wrapper boundary, where
 * the map answers with both sides of the wrapper's token. This runs on every
 * such keystroke, so it is proven from the tokens beside the splice alone.
 */
function wrappedEdgeTyping({ before, source, format, map, transactions, opens, closes }) {
  const step = onlyReplace(transactions);
  if (!step || step.from !== step.to || step.slice.openStart || step.slice.openEnd || step.slice.content.childCount !== 1) return null;
  const typed = step.slice.content.firstChild;
  if (!typed.isText || !typed.marks.length && !map.spans?.length) return null;
  const $at = before.doc.resolve(step.from);
  if (!isParagraph($at.parent)) return null;
  if (!typed.marks.length) {
    // TeX consumes a comment and its newline. If the next visible character
    // starts a mark, plain text belongs before the comment, outside the mark.
    if (format !== "latex" || !$at.nodeBefore?.isText || $at.nodeBefore.marks.length ||
        !$at.nodeAfter?.isText || !$at.nodeAfter.marks.length || /[\r\n]/.test(typed.text)) return null;
    const from = map.toSource(step.from, -1);
    const span = map.spans.find(item => item.from === from);
    const token = opens(wrappers($at.nodeAfter));
    if (!span || !token || !source.startsWith(token, span.to) ||
        span.to + token.length !== map.toSource(step.from, 1)) return null;
    return [{ from, to: from, expected: "", insert: escapeNativeText(typed.text, format) }];
  }
  let atStart = $at.parentOffset === 0;
  // Hidden comments can prevent a whole-paragraph rewrite. Use the same
  // exact token check at a boundary between styled and plain prose.
  if (!atStart && $at.parentOffset !== $at.parent.content.size) {
    if (!map.spans?.length || !$at.nodeBefore?.isText || !$at.nodeAfter?.isText) return null;
    atStart = !$at.nodeBefore.marks.length;
    if (!atStart && $at.nodeAfter.marks.length) return null;
  }
  const edge = atStart ? $at.nodeAfter : $at.nodeBefore;
  if (!edge?.isText || edge.marks.length !== typed.marks.length || !edge.marks.every(mark => mark.isInSet(typed.marks))) return null;
  // Escaped text and spaces beside a Markdown delimiter are left to the serializer.
  const { text } = typed;
  if (/[\r\n]/.test(text) || escapeNativeText(text, format) !== text) return null;
  if ((format === "markdown" || format === "quarto") &&
      (/^\s|\s$/.test(text) || /\s/.test(text) && edge.marks.some(mark => /^[~^]$/.test(mark.attrs.sourceOpen || "")))) return null;
  const token = atStart ? opens(wrappers(edge)) : closes(wrappers(edge));
  // A letter would extend a command name that ends the opening token.
  if (atStart && format === "latex" && /\\[A-Za-z@]+$/.test(token)) return null;
  const from = map.toSource(step.from, atStart ? 1 : -1);
  if (!Number.isInteger(from) || (atStart ? source.slice(Math.max(0, from - token.length), from) : source.slice(from, from + token.length)) !== token) return null;
  return [{ from, to: from, expected: "", insert: text }];
}

/** The native line prefix (indentation or quote markers) for prose at `start`, and the line start it was read from. */
export function linePrefix(source, start, quoteFrom) {
  // lastIndexOf clamps a negative position to 0, so offset 0 is answered here.
  const lineStart = offset => offset > 0 ? source.lastIndexOf("\n", offset - 1) + 1 : 0;
  let lineFrom = lineStart(start);
  if (quoteFrom == null) return { lineFrom, prefix: /^[ \t]*/.exec(source.slice(lineFrom))[0] };
  const prefix = () => /^[ \t]*(?:>[ \t]?)*/.exec(source.slice(lineFrom))[0];
  // A lazy quote line has no marker of its own. lineStart(offset) is at most
  // offset, so each step makes lineFrom smaller by at least one.
  while (lineFrom > quoteFrom && !prefix().includes(">")) lineFrom = lineStart(lineFrom - 1);
  return prefix().includes(">") ? { lineFrom, prefix: prefix() } : null;
}

// LaTeX layouts that hold any number of paragraphs; the others give each paragraph a fixed place.
const proseLayout = /^latex-layout-(?:otherlanguage-.*|center|flushleft|flushright|quote|quotation|multicols|spacing|landscape|verse)$/;

/** Whether native source can hold a paragraph break at this selection. */
export function takesParagraphs($from, $to, format) {
  const block = $from.parent;
  if (!$from.sameParent($to) || block.attrs.listKind || block.attrs.layoutLabel ||
      !(isParagraph(block) || isHeading(block) && format !== "latex")) return false;
  for (let depth = $from.depth - 1; depth > 0; depth--) {
    if (!["container", "blockquote"].includes($from.node(depth).type.name)) return false;
  }
  const { attrs } = $from.node(-1);
  return !attrs.listRanges && !["cventry", "figure"].includes(attrs.environment) &&
    (!attrs.sourceRanges || proseLayout.test(attrs.environment));
}

/**
 * Fit a pasted slice to the caret: lists, headings and other blocks become
 * paragraphs of text, and one line where no paragraph break can be written.
 */
export function fitPastedBlocks(slice, state, format) {
  const { $from, $to } = state.selection, { schema } = state;
  const first = slice.content.firstChild;
  if (!$from.parent.inlineContent || !first || first.isInline) return slice;
  const rows = [];
  let objects = false, count = 0;
  slice.content.descendants(node => {
    if (node.isAtom) objects = true;
    if (!node.isTextblock) return true;
    count++;
    const row = [];
    let visible = false;
    node.forEach(child => {
      if (!child.isText || child.text.trim()) visible = true;
      row.push(child.isText && /[\r\n]/.test(child.text) ? schema.text(child.text.replace(/\s*[\r\n]\s*/g, " "), child.marks) : child);
    });
    if (visible) rows.push(row);
    return false;
  });
  // Native objects have no text form to fall back to. They would split the title of a LaTeX frame or box, so it takes only text.
  if (objects ? $from.parent.attrs.command !== "frame-title" : count === 1 && isParagraph(first)) return slice;
  const breaks = takesParagraphs($from, $to, format);
  if (!rows.length) return breaks ? slice : state.doc.slice(0, 0);
  const contents = breaks ? rows : [rows.reduce((line, row) => {
    const marks = line.at(-1).marks.filter(mark => mark.isInSet(row[0].marks));
    return [...line, schema.text(" ", marks), ...row];
  })];
  const fitted = schema.topNodeType.create(null, contents.map(content => schema.nodes.paragraph.create({ format }, content)));
  return fitted.slice(1, fitted.content.size - 1);
}

/** Several paragraphs pasted inside one paragraph or heading: the first joins the left half, the last the right half. */
function pastePlan({ before, format, transactions, source, at, opens, closes, native, braceDepth, finish }) {
  const step = onlyReplace(transactions);
  if (!step || step.slice.openStart !== 1 || step.slice.openEnd !== 1 || step.slice.content.childCount < 2) return null;
  const rows = step.slice.content.content;
  const $from = before.doc.resolve(step.from), $to = before.doc.resolve(step.to);
  const block = $from.parent;
  // A slice without text is a plain break.
  if (!rows.some(row => row.content.size) || !takesParagraphs($from, $to, format) ||
      rows[0].type !== block.type || !rows.slice(1).every(isParagraph)) return null;
  const removed = block.content.cut($from.parentOffset, $to.parentOffset);
  if (removed.childCount > 1 || removed.firstChild && !removed.firstChild.isText) return declined;

  const atStart = $from.parentOffset === 0, opening = atStart || removed.size > 0;
  const anchor = removed.firstChild || (atStart ? $from.nodeAfter : $from.nodeBefore);
  const marks = wrappers(anchor);
  let from = at(step.from, opening ? 1 : -1);
  let to = removed.size ? at(step.to, -1) : from;
  const first = rows[0].content, last = rows.at(-1).content;
  // Marks that went through the clipboard have lost their source spelling.
  const matches = (mark, other) => mark.type === other.type && (!other.attrs.sourceOpen || other.attrs.sourceOpen === mark.attrs.sourceOpen);
  const inside = [...first.content, ...last.content].every(child => marks.every(mark => child.marks.some(other => matches(mark, other))));
  let shut = "", reopen = "", outer = marks;
  if (!inside) {
    outer = [];
    const other = removed.size ? anchor : atStart ? null : $from.nodeAfter;
    const shared = marks.filter(mark => other?.marks.some(item => item.eq(mark))).length;
    if (shared === marks.length) { shut = closes(marks); reopen = opens(marks); }
    else if (shared) return declined;
    else from = to = atStart ? from - opens(marks).length : from + closes(marks).length;
  }
  const strip = content => content.content.map(child => child.mark(child.marks.filter(other => !outer.some(mark => matches(mark, other)))));

  const start = at($from.start(), 1) - opens(wrappers(block.firstChild)).length;
  let quoteFrom = null;
  for (let depth = $from.depth - 1; depth > 0; depth--) {
    if ($from.node(depth).type.name === "blockquote") quoteFrom = at($from.before(depth), -1) || 0;
  }
  if (!(to >= from) || Number.isNaN(start)) return declined;
  const line = linePrefix(source, start, quoteFrom);
  if (!line || source[from - 1] === "\\") return declined;
  if (format === "latex" && braceDepth(source.slice(start, from) + (inside ? closes(outer) : shut)) !== 0) return declined;
  const newline = nativeNewline(source);
  const separator = newline + line.prefix.trimEnd() + newline + line.prefix;
  const insert = [
    shut + native(strip(first), atStart && isParagraph(block)) + closes(outer),
    ...rows.slice(1, -1).map(row => native(row.content.content, true)),
    opens(outer) + native(strip(last), true) + reopen,
  ].join(separator);
  // Escaped plain text inside plain prose needs only its blocks checked: a dash or URL may read back as one symbol.
  const plain = node => !node || node.isText && !node.marks.length;
  const sizes = !plain(anchor) || !rows.every(row => row.content.content.every(plain));
  return finish({ from, to, expected: source.slice(from, to), insert }, sizes);
}

/** Escape the text of new prose. Inline objects, and code in Markdown, are native source already. */
export function escapeProse(nodes, format, opensParagraph = false) {
  const verbatim = node => (format === "markdown" || format === "quarto") && node.marks.some(mark => mark.type.name === "code");
  return nodes.map((node, index) => {
    if (!node.isText || verbatim(node)) return node;
    const text = escapeNativeText(node.text, format, "");
    return node.type.schema.text(opensParagraph && !index && !node.marks.length ? escapeParagraphStart(text, format) : text, node.marks);
  });
}

/**
 * Plan a paragraph break (Enter), a paragraph typed after Enter, a paste of
 * several paragraphs, or the join that reverses a break, as one splice. The
 * result must reparse to the live structure; otherwise the edit is declined.
 */
export function paragraphBoundaryPlan({ before, after, source, format, map, window, transactions = [], markOpen, markClose, braceDepth, serializeOneBlock, parseSource = parse }) {
  const opens = marks => marks.map(mark => markOpen(mark, format)).join("");
  const closes = marks => [...marks].reverse().map(mark => markClose(mark, format)).join("");
  const typing = wrappedEdgeTyping({ before, source, format, map, transactions, opens, closes });
  if (typing) return typing;
  // Only edits that can move a paragraph boundary pay for the comparison and the reparse below.
  const pendingBefore = transactions.map(tr => tr.getMeta?.("pendingParagraph")).find(meta => meta?.before);
  if (inlineOnly(transactions) && !pendingBefore) return null;

  const at = (position, assoc) => {
    const offset = map.toSource(position, assoc);
    return Number.isInteger(offset) ? offset : NaN;
  };
  const finish = (change, sizes = true) => {
    if (format === "latex") [change] = terminateControlWords([change], source, map);
    // Checked as planTransaction will write it: that adds the same blank lines, once.
    const result = applySourceChanges(source, padBlankParagraph({ changes: [change], before, after, map, source, format }));
    if (result == null) return declined;
    try {
      const json = parseSource(result, format);
      exposeBlankParagraphs(json, after.doc);
      if (format === "typst") exposeCommittedUrls(json, after.doc);
      const parsed = before.doc.type.schema.nodeFromJSON(json);
      return parsed.childCount === after.doc.childCount &&
        window.newChanged.every(({ node }, index) => shape(node, sizes) === shape(parsed.child(window.prefix + index), sizes) ||
          sameButReferences(node, parsed.child(window.prefix + index)) ||
          shape(withVideos(node, parsed.child(window.prefix + index)), sizes) === shape(parsed.child(window.prefix + index), sizes)) ? [change] : declined;
    } catch { return declined; }
  };
  const { paragraph } = before.doc.type.schema.nodes;
  const native = (nodes, opensParagraph = false) => nodes.length
    ? serializeOneBlock(paragraph.create({ format }, escapeProse(nodes, format, opensParagraph)), format) : "";
  const paste = pastePlan({ before, format, transactions, source, at, opens, closes, native, braceDepth, finish });
  if (paste) return paste;

  const { removed, added, pos, quoteAt, parent, previous, following } = changedSiblings(before.doc, after.doc);
  // Lists write their own item markers.
  if (parent.type.name === "list_item" || parent.attrs.environment?.startsWith("typst-list-")) return null;
  const topLevel = parent === before.doc, quoted = quoteAt != null;
  const splits = removed.length === 1 && added.length === 2 &&
    (isParagraph(removed[0]) && added.every(isParagraph) ||
     isHeading(removed[0]) && isHeading(added[0]) && (isHeading(added[1]) || isParagraph(added[1])));
  // A paste into the empty paragraph that Enter left can add several.
  const pasted = added.length > 1 && transactions.some(tr => tr.getMeta?.("pendingParagraph"));
  const inserts = !removed.length && (added.length === 1 && !topLevel || pasted) && added.every(isParagraph) && previous && isParagraph(previous);
  const joins = removed.length === 2 && added.length === 1 && [...removed, ...added].every(isParagraph);
  if (pendingBefore && !removed.length && added.length === 1 && isParagraph(added[0]) &&
      !topLevel && following && isParagraph(following) && added[0].content.size) {
    let pendingPosition;
    try { pendingPosition = after.doc.resolve(pos + 1); }
    catch { return declined; }
    if (!takesParagraphs(pendingPosition, pendingPosition, format)) return declined;
    // Back up over the opening marks, leaving the original line prefix intact.
    const nativeStart = at(pos + 1, 1) - opens(wrappers(following.firstChild)).length;
    if (Number.isNaN(nativeStart)) return declined;
    const line = linePrefix(source, nativeStart, quoteAt == null ? null : at(quoteAt, -1) || 0);
    if (!line || line.lineFrom > nativeStart || source.slice(line.lineFrom, nativeStart) !== line.prefix) return declined;
    const content = native(added[0].content.content, true);
    if (!content) return declined;
    const insert = `${line.prefix}${content}${nativeNewline(source)}${line.prefix.trimEnd()}${nativeNewline(source)}`;
    return finish({ from: line.lineFrom, to: line.lineFrom, expected: "", insert });
  }
  if (!splits && !inserts && !joins) {
    // An empty paragraph at the start of a container has no native spelling.
    return !topLevel && !removed.length && added.length === 1 && isParagraph(added[0]) && !added[0].content.size ? declined : null;
  }

  // Wrappers that cover both sides of the break, and those that end or start at it.
  const edges = (left, right, same) => {
    const a = wrappers(left), b = wrappers(right);
    let common = 0;
    while (common < a.length && common < b.length && same(a[common], b[common])) common++;
    return { shut: closes(a.slice(0, common)), reopen: opens(b.slice(0, common)), ending: closes(a.slice(common)), starting: opens(b.slice(common)) };
  };

  if (joins) {
    const [left, right] = removed, [joined] = added;
    const seamEnd = joined.content.size - right.content.size;
    if (seamEnd < left.content.size || !joined.content.cut(0, left.content.size).eq(left.content) || !joined.content.cut(seamEnd).eq(right.content)) return null;
    const seam = joined.textBetween(left.content.size, seamEnd, "\n", "\ufffc");
    const edge = edges(left.lastChild, right.firstChild, (a, b) => a.type === b.type &&
      markOpen(a, format) === markOpen(b, format) && markClose(a, format) === markClose(b, format));
    const from = at(pos + left.nodeSize - 1, -1) + edge.ending.length;
    const to = at(pos + left.nodeSize + 1, 1) - edge.starting.length;
    if (!(to >= from) || seam.includes("\ufffc")) return null;
    const expected = source.slice(from, to);
    const gap = expected.slice(edge.shut.length, expected.length - edge.reopen.length);
    if (expected !== edge.shut + gap + edge.reopen || !(quoted ? /^[\s>]*$/ : /^\s*$/).test(gap)) return null;
    return finish({ from, to, expected, insert: escapeNativeText(seam, format) });
  }

  const block = inserts ? previous : removed[0];
  const contentFrom = inserts ? pos - previous.nodeSize + 1 : pos + 1;
  const start = at(contentFrom, 1) - opens(wrappers(block.firstChild)).length;
  if (Number.isNaN(start)) return declined;
  const line = linePrefix(source, start, quoteAt == null ? null : at(quoteAt, -1) || 0);
  if (!line) return declined;
  const { lineFrom, prefix } = line;
  const newline = nativeNewline(source);
  let separator = newline + prefix.trimEnd() + newline + prefix;
  if (isHeading(block)) {
    const marker = format === "latex" ? null : /^[ \t]*(?:#{1,6}|=+)[ \t]+/.exec(source.slice(lineFrom, start))?.[0];
    if (!marker) return declined;
    separator = newline + (isHeading(added[1]) ? marker : prefix);
  }

  if (inserts) {
    const parts = added.map(node => native(node.content.content, true));
    const from = at(pos - 1, -1) + closes(wrappers(previous.lastChild)).length;
    if (!parts.every(Boolean) || Number.isNaN(from) || source[from - 1] === "\\") return declined;
    return finish({ from, to: from, expected: "", insert: parts.map(part => separator + part).join("") });
  }

  const [left, right] = added;
  const rightAt = block.content.size - right.content.size;
  if (!left.content.size || !right.content.size || rightAt < left.content.size ||
      !block.content.cut(0, left.content.size).eq(left.content) || !block.content.cut(rightAt).eq(right.content)) return declined;
  const edge = edges(left.lastChild, right.firstChild, (a, b) => a.eq(b));
  const leftEnd = pos + 1 + left.content.size;
  let from = at(leftEnd, -1), to;
  if (rightAt === left.content.size) {
    // At an inline atom the map answers with the atom's own edge, past the wrapper tokens.
    if (!right.firstChild.isText) from -= edge.starting.length;
    else from += edge.ending.length;
    to = from;
  } else {
    from += edge.ending.length;
    to = at(pos + 1 + rightAt, 1) - edge.starting.length;
  }
  if (!(to >= from) || source.slice(from - edge.ending.length, from) !== edge.ending || source[from - 1] === "\\" ||
      source.slice(from, to) !== block.textBetween(left.content.size, rightAt, "\n", "\ufffc")) return declined;
  // Markdown emphasis cannot close after a space, so the space stays outside.
  const space = edge.shut && (format === "markdown" || format === "quarto") ? /[ \t]*$/.exec(source.slice(start, from))[0] : "";
  from -= space.length;
  if (format === "latex" && braceDepth(source.slice(start, from) + edge.shut) !== 0) return declined;
  const lead = isParagraph(right) && !right.firstChild.marks.length
    ? paragraphStartEscape(source, to, format) : { to, insert: "" };
  // Markdown reads a dash run as one symbol or as text depending on its neighbours, so its size can change at a break.
  const dashes = (format === "markdown" || format === "quarto") && (source.startsWith("--", to) || /--\s*$/.test(source.slice(start, from)));
  return finish({ from, to: lead.to, expected: source.slice(from, lead.to), insert: edge.shut + space + separator + edge.reopen + lead.insert },
    Boolean(edge.shut) || !dashes);
}
