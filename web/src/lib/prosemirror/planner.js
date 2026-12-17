import { isAuthorNote } from "./latex-author-notes.js";
import { encodeTypstProse, decodeTypstProse, typstFrontmatter } from "./typst-frontmatter.js";
import { terminateControlWords } from "./latex-control-word.js";
import { guardLatexItems } from "./latex-item-text.js";
import { guardLatexRows } from "./latex-row-guard.js";
import { htmlCellChange, htmlTablesArePlain, htmlTablesAreUnchanged, insideHtmlTable } from "./markdown-html-table.js";
import { LIST_TABLE_TRIM, cellHasComplexInline, changedListTableCells, fitFixedColumnCell, missingOuterPipes, tableCellRanges } from "./tables.js";
import { fitPandocGridCellLine } from "./pandoc-tables.js";
import { displayWidth } from "../pipe-tables.js";
import { listTrail } from "./markdown-lists.js";
import { structuralChanges } from "./structure.js";
import { escapeProse, paragraphBoundaryPlan } from "./container-split.js";
import { parse, serialize } from "./core.js";
import { Mapping } from "prosemirror-transform";
import { Slice } from "prosemirror-model";
import { inScript, isScriptEscape } from "./typst-script-escapes.js";
import { applySourceChanges, escapeNativeText, joinChangesAtSameStart, minimalChange, nativeNewline, paragraphStartEscape } from "./native.js";
import { encodeMetadataTitle, findMetadataTitle, metadataPrefix } from "./metadata-title.js";
import { markdownMetadataFields, quartoMetadata, replaceQuartoMetadata } from "./quarto-metadata.js";
import { quartoCaption, replaceQuartoCaption, quartoVisibleTextFields, spellQuartoVisibleText } from "./quarto-caption.js";
import { projectComments } from "./comments.js";
import { scanInlineCode, typstLinks } from "./inline-scanner.js";
import { commandTakesNext } from "./command-follower.js";
import { escapedCharacter, spellsText, visibleInlineText } from "./escaped-text.js";
import { subfloatPanels } from "./latex-subfloat.js";
import { blankHeadingPlan, blankParagraphAt, onlyBlankParagraphsDiffer, padBlankParagraph } from "./blank-paragraphs.js";
import { emptyDivDeletion } from "./empty-div.js";
import { proseAtomSource, removedAtomsAsText, styledAtomsAsText } from "./prose-atoms.js";

const fail = reason => ({ reason });
const hiddenCommentFailure = span => ({ reason: "transaction-crosses-hidden-comment", from: span.from, to: span.to });
const asJSON = node => node?.toJSON ? node.toJSON() : node;
const sameNode = (a, b) => a?.eq ? a.eq(b) : JSON.stringify(asJSON(a)) === JSON.stringify(asJSON(b));
const textOf = node => {
  if (!node) return null;
  if (node.type?.name === "text" || node.type === "text") return node.text || "";
  if (node.isAtom || node.type?.spec?.atom || node.type === "math_inline" || node.type === "citation" || node.type === "raw_inline") return null;
  const children = [];
  const content = node.content;
  if (content?.forEach) content.forEach(child => children.push(textOf(child)));
  else for (const child of content || []) children.push(textOf(child));
  return children.some(child => child == null) ? null : children.join("");
};
const childrenOf = doc => {
  const out = [];
  doc.forEach((node, offset) => out.push({ node, from: offset, to: offset + node.nodeSize }));
  return out;
};
const plainReplaceStep = step => step?.jsonID === "replace" &&
  Number.isInteger(step.from) && Number.isInteger(step.to) && step.to >= step.from &&
  Number.isInteger(step.slice?.size) && typeof step.getMap === "function" &&
  !("gapFrom" in step) && !("insert" in step);
export const singleTextblockWindow = (before, after, transactions) => {
  if (transactions.length !== 1) return null;
  const transaction = transactions[0];
  if (transaction?.docChanged !== true || transaction.before !== before.doc || transaction.doc !== after.doc ||
      transaction.steps?.length !== 1 || !plainReplaceStep(transaction.steps[0]) ||
      transaction.getMeta?.("pendingParagraph")) return null;
  const step = transaction.steps[0];
  let oldResolved, oldEndResolved, newResolved;
  try {
    oldResolved = before.doc.resolve(step.from);
    oldEndResolved = before.doc.resolve(step.to);
    newResolved = after.doc.resolve(step.from + step.slice.size);
  } catch { return null; }
  if (!oldResolved.parent.inlineContent || !oldEndResolved.parent.inlineContent || !newResolved.parent.inlineContent ||
      oldResolved.depth < 1 || oldEndResolved.depth < 1 || newResolved.depth < 1 ||
      oldResolved.index(0) !== oldEndResolved.index(0) || oldResolved.index(0) !== newResolved.index(0) ||
      before.doc.childCount !== after.doc.childCount) return null;
  const index = oldResolved.index(0);
  const oldNode = before.doc.child(index), newNode = after.doc.child(index);
  if (oldNode.type.name !== "paragraph" || newNode.type.name !== "paragraph") return null;
  const oldFrom = oldResolved.before(1), newFrom = newResolved.before(1);
  return {
    // This fast path is only used outside pending-paragraph insertion, whose
    // planner needs the complete block list. Other planner branches use only
    // the changed owners and their exact document positions.
    oldBlocks: [], newBlocks: [], prefix: index, suffix: 0,
    oldChanged: [{ node: oldNode, from: oldFrom, to: oldFrom + oldNode.nodeSize, index }],
    newChanged: [{ node: newNode, from: newFrom, to: newFrom + newNode.nodeSize, index }],
  };
};
const commonWindow = (before, after, transactions) => {
  const localized = singleTextblockWindow(before, after, transactions);
  if (localized) return localized;
  const oldBlocks = childrenOf(before.doc);
  const newBlocks = childrenOf(after.doc);
  let prefix = 0;
  while (prefix < oldBlocks.length && prefix < newBlocks.length && sameNode(oldBlocks[prefix].node, newBlocks[prefix].node)) prefix++;
  let suffix = 0;
  while (suffix < oldBlocks.length - prefix && suffix < newBlocks.length - prefix &&
         sameNode(oldBlocks[oldBlocks.length - 1 - suffix].node, newBlocks[newBlocks.length - 1 - suffix].node)) suffix++;
  return {
    oldBlocks, newBlocks, prefix, suffix,
    oldChanged: oldBlocks.slice(prefix, oldBlocks.length - suffix),
    newChanged: newBlocks.slice(prefix, newBlocks.length - suffix),
  };
};
const mapSource = (map, pos, assoc) => {
  const value = map?.toSource?.(pos, assoc);
  return Number.isInteger(value) ? value : null;
};
const mapVisual = (map, offset, assoc) => {
  const value = map?.toVisual?.(offset, assoc);
  return Number.isInteger(value) ? value : null;
};
const inlineParent = (doc, pos) => {
  try {
    const resolved = doc.resolve(pos);
    return resolved.parent.inlineContent ? resolved.parent : null;
  } catch { return null; }
};
const hasOnlyWhitespace = value => /^\s*$/.test(value);
const noAtoms = (doc, from, to) => {
  let safe = true;
  doc.nodesBetween(from, to, node => {
    if (node.isAtom && !node.isText) safe = false;
  });
  return safe;
};
const activeMarks = (doc, from, to) => {
  let marks = null;
  doc.nodesBetween(from, to, node => {
    if (!node.isText && proseAtomSource(node) == null) return;
    if (marks == null) marks = node.marks;
    else if (marks.some(mark => !node.marks.some(other => mark.type === other.type && JSON.stringify(mark.attrs) === JSON.stringify(other.attrs))) ||
             node.marks.some(mark => !marks.some(other => mark.type === other.type && JSON.stringify(mark.attrs) === JSON.stringify(other.attrs)))) marks = [];
  });
  return marks || [];
};
const markOpen = (mark, format) => mark.attrs?.sourceOpen || (format === "latex"
  ? mark.type.name === "strong" ? "\\textbf{" : "\\emph{"
  : format === "typst" ? mark.type.name === "strong" ? "*" : "_"
    : mark.type.name === "strong" ? "**" : "*");
const markClose = (mark, format) => mark.attrs?.sourceClose || (format === "latex"
  ? "}"
  : format === "typst" ? mark.type.name === "strong" ? "*" : "_"
    : mark.type.name === "strong" ? "**" : "*");
// Wrappers open in source order, which can differ from the schema's mark order.
const nativeOrder = marks => marks.map((mark, index) => ({ mark, order: mark.attrs?.sourceOrder ?? index }))
  .sort((a, b) => a.order - b.order).map(({ mark }) => mark);
const FIXED_WIDTH_TABLE = /^markdown-(simple|multiline|grid)-table$/;
const hasGridAlignment = table => table.attrs.environment === "markdown-grid-table" && /^\+[-=+]*:/m.test(table.attrs.raw);
const inAlignedGrid = $pos => $pos.depth > 3 && hasGridAlignment($pos.node(-3));
// Wrappers that only format their text. Others carry structure (CV fields, boxes, anchors) and stay when emptied.
const FORMATTING_MARKS = new Set(["strong", "em", "em_nested", "link", "kbd", "code", "underline", "strike", "smallcaps",
  "overline", "highlight", "subscript", "superscript", "roman", "normal", "sans", "slanted", "upright", "medium", "latex_declaration_group"]);
const formattingMark = mark => FORMATTING_MARKS.has(mark.type.name) || isAuthorNote(mark);
/**
 * Widen a deletion over the delimiters of every formatting wrapper it empties.
 * Returns null when such a wrapper's delimiters do not touch the deleted source.
 * The wrapper stays where a command before it would take the text after it.
 */
function emptiedWrapperRange({ doc, from, to, source, range, format, marks = activeMarks(doc, from, to) }) {
  const neighbours = [doc.resolve(from).nodeBefore, doc.resolve(to).nodeAfter].filter(Boolean);
  const emptied = marks.filter(mark => formattingMark(mark) &&
    !/^(?:epigraph|lettrine)-/.test(mark.attrs.variant || "") &&
    !mark.attrs.sourceOpen?.startsWith("\\hypertarget") && !neighbours.some(node => mark.isInSet(node.marks)));
  if (emptied.length && commandTakesNext(doc, from, to, format)) return range;
  let { from: start, to: end } = range;
  while (emptied.length) {
    const index = emptied.findIndex(mark => source.endsWith(markOpen(mark, format), start) &&
      source.startsWith(markClose(mark, format), end));
    if (index < 0) return null;
    const [mark] = emptied.splice(index, 1);
    start -= markOpen(mark, format).length;
    end += markClose(mark, format).length;
  }
  return { from: start, to: end };
}
/**
 * The edge of an escape maps inside its wrapper. Text edited there without the
 * wrapper's mark lies past the closing token, or before the opening one.
 */
function outsideWrappers({ doc, pos, at, marks, source, format }) {
  const { nodeBefore, nodeAfter } = doc.resolve(pos);
  const stays = (mark, other) => marks.some(item => item.type === mark.type) || Boolean(other && mark.isInSet(other.marks));
  const native = (node, index) => node?.isText ? escapeNativeText([...node.text].at(index), format)
    : node && escapedCharacter(node, format) != null ? node.attrs.raw ?? node.attrs.value : null;
  const left = native(nodeBefore, -1), right = native(nodeAfter, 0);
  if (left && source.endsWith(left, at)) {
    for (const mark of nativeOrder(nodeBefore.marks).reverse()) {
      const close = markClose(mark, format);
      if (stays(mark, nodeAfter) || !source.startsWith(close, at)) break;
      at += close.length;
    }
  } else if (right && source.startsWith(right, at)) {
    for (const mark of nativeOrder(nodeAfter.marks).reverse()) {
      const open = markOpen(mark, format);
      if (stays(mark, nodeBefore) || !source.endsWith(open, at)) break;
      at -= open.length;
    }
  }
  return at;
}
/**
 * Beside an atom, the edge of styled text maps to the atom, so outside the text's own wrapper.
 * Move it in, past the tokens of formatting that the edit keeps (`inserted` is null for a deletion).
 * For typed text, `covered` lists the marks whose wrappers are around the result.
 * The map keeps the atom's edge, since typing unstyled text and deleting the atom rely on it.
 */
function insideWrappers({ doc, from, to, range, marks, inserted, source, format }) {
  const { nodeBefore } = doc.resolve(from), { nodeAfter } = doc.resolve(to);
  const shared = (node, mark) => Boolean(node && mark.isInSet(node.marks));
  const outer = (node, mark) => node && !node.isText && !shared(node, mark);
  let { from: start, to: end } = range;
  if (from === to) {
    // Typed text joins the styled text on its other side as far as it has that text's marks, or a bare one from Bold or Italic.
    const after = nodeBefore && !nodeBefore.isText, atom = after ? nodeBefore : nodeAfter, text = after ? nodeAfter : nodeBefore;
    if (!atom || atom.isText || text && !text.isText) return range;
    const covered = [...atom.marks];
    const bare = mark => Object.values(mark.attrs).every(value => value == null || value === "");
    for (const mark of nativeOrder(text?.marks || [])) {
      if (shared(atom, mark)) continue;
      if (!marks.some(item => item.eq(mark) || item.type === mark.type && bare(item))) break;
      const token = after ? markOpen(mark, format) : markClose(mark, format);
      if (after ? !source.startsWith(token, start) : !source.endsWith(token, start)) break;
      start += after ? token.length : -token.length;
      covered.push(mark);
    }
    return { from: start, to: start, covered };
  }
  for (const mark of nativeOrder(marks)) {
    if (!shared(nodeBefore, mark) && !shared(nodeAfter, mark) && !formattingMark(mark) || inserted && !mark.isInSet(inserted)) break;
    const open = markOpen(mark, format), close = markClose(mark, format);
    if (outer(nodeBefore, mark) && source.startsWith(open, start)) start += open.length;
    if (outer(nodeAfter, mark) && source.endsWith(close, end)) end -= close.length;
  }
  return { from: start, to: end };
}
/**
 * The outer pipes a pipe-table row needs once its first or last cell is cleared,
 * because without them the empty cell is no longer counted as a column.
 * Returns null when the cell's source holds more than the cleared range.
 */
function clearedCellPipes({ doc, from, to, source, range }) {
  const $from = doc.resolve(from);
  const table = $from.depth > 3 ? $from.node(-3) : null;
  if (table?.type.name !== "table" || !table.attrs.separator || from !== $from.start() || to !== $from.end()) return [];
  const start = range.from ? source.lastIndexOf("\n", range.from - 1) + 1 : 0;
  const newline = source.indexOf("\n", range.to);
  let end = newline < 0 ? source.length : newline;
  if (end > range.to && source[end - 1] === "\r") end--;
  const column = $from.index(-2), missing = missingOuterPipes(source.slice(start, end));
  const pipes = [];
  for (const [needed, at, padding] of [
    [missing.left && column === 0, start, source.slice(start, range.from)],
    [missing.right && column === $from.node(-2).childCount - 1, end, source.slice(range.to, end)],
  ]) {
    if (!needed) continue;
    if (padding.trim()) return null;
    pipes.push({ from: at, to: at, expected: "", insert: "|" });
  }
  return pipes;
}
/**
 * Text typed into an emptied cell goes between the padding the live cell still holds.
 * A fresh parse cannot split a blank cell. In LaTeX, reconcileCell in table-spaces.js
 * has already restored the split, so the mapped offset is exact.
 */
function emptyCellOffset({ doc, pos, basePos, source, at, format, map }) {
  const $pos = doc.resolve(pos);
  if (format === "latex" || $pos.parent.content.size || $pos.depth < 4 || $pos.node(-1).type.name !== "table_cell") return at;
  const before = /[ \t\r\n]*$/.exec($pos.parent.attrs.leading || "")[0];
  const after = /^[ \t\r\n]*/.exec($pos.parent.attrs.trailing || "")[0];
  if (FIXED_WIDTH_TABLE.test($pos.node(-3).attrs.environment)) {
    // Emptying a fixed-width cell grew its trailing padding, so count from its left edge.
    const block = map.blocks.find(entry => entry.from < basePos && basePos < entry.to);
    const parsed = block?.node.resolve(basePos - block.from - 1).parent;
    if (!parsed || parsed.content.size) return at;
    const start = at - (parsed.attrs.leading || "").length;
    return /^ *$/.test(source.slice(start, start + before.length)) ? start + before.length : at;
  }
  const blank = (format === "markdown" || format === "quarto" ? /^[ \t]*/ : /^[ \t\r\n]*/).exec(source.slice(at))[0];
  const offset = at + blank.length - after.length;
  return offset >= before.length && source.slice(offset - before.length, offset + after.length) === before + after ? offset : at;
}
const markKey = mark => `${mark.type.name}:${JSON.stringify(mark.attrs || {})}`;
function wrapperChange({ source, from, to, oldMarks, newMarks, text, format }) {
  const oldByType = new Map(oldMarks.map(mark => [mark.type.name, mark]));
  const newByType = new Map(newMarks.map(mark => [mark.type.name, mark]));
  if (oldMarks.some(mark => newByType.has(mark.type.name) && markKey(mark) !== markKey(newByType.get(mark.type.name)))) return null;
  const removed = oldMarks.filter(mark => !newByType.has(mark.type.name));
  const added = newMarks.filter(mark => !oldByType.has(mark.type.name));
  if (!removed.length && !added.length) return null;
  // Bold inside `#super[...]` reads back as one atom. The serializer puts it around the script.
  if (format === "typst" && added.length && inScript({ marks: oldMarks })) return null;
  let start = from, end = to;
  for (const mark of removed) {
    const open = markOpen(mark, format), close = markClose(mark, format);
    if (source.slice(start - open.length, start) !== open || source.slice(end, end + close.length) !== close) return null;
    start -= open.length;
    end += close.length;
  }
  const inside = source.slice(from, to);
  if (inside !== text) return null;
  const open = added.map(mark => markOpen(mark, format)).join("");
  const close = [...added].reverse().map(mark => markClose(mark, format)).join("");
  return { from: start, to: end, expected: source.slice(start, end), insert: `${open}${inside}${close}` };
}
function inlineTextPlan({ before, after, source, format, map, diff }) {
  const { from, beforeTo, afterTo } = diff;
  if (inlineParent(before.doc, from) !== inlineParent(before.doc, beforeTo) ||
      !inlineParent(after.doc, from) || inlineParent(after.doc, from) !== inlineParent(after.doc, afterTo) ||
      !noAtoms(before.doc, from, beforeTo) || !noAtoms(after.doc, from, afterTo)) return null;
  const oldText = before.doc.textBetween(from, beforeTo, "\n", "\ufffc");
  const newText = after.doc.textBetween(from, afterTo, "\n", "\ufffc");
  if (oldText.includes("\ufffc") || newText.includes("\ufffc")) return null;
  const range = sourceRangeFor(map, from, beforeTo);
  if (!range) return null;
  let { from: sourceFrom, to: sourceTo } = range;
  let expected = source.slice(sourceFrom, sourceTo);
  const html = htmlCellChange(before.doc, from, source, range, oldText, newText);
  if (html !== undefined) return html && [html];
  if (oldText === newText) {
    const replacement = wrapperChange({ source, from: sourceFrom, to: sourceTo,
      oldMarks: activeMarks(before.doc, from, beforeTo), newMarks: activeMarks(after.doc, from, afterTo),
      text: oldText, format });
    return replacement ? [replacement] : null;
  }
  const inner = from === beforeTo ? range : insideWrappers({ doc: before.doc, from, to: beforeTo, range, format, source,
    marks: activeMarks(before.doc, from, beforeTo), inserted: newText ? activeMarks(after.doc, from, afterTo) : null });
  ({ from: sourceFrom, to: sourceTo } = inner);
  expected = source.slice(sourceFrom, sourceTo);
  const metadataParent = inlineParent(after.doc, from);
  const typstField = format === "typst" && metadataParent?.type.name === "metadata_field"
    ? typstFrontmatter(metadataPrefix(source, format))[metadataParent.attrs.fieldIndex] : null;
  const bracketTypst = (format !== "typst" && metadataParent?.attrs.kind === "abstract") || typstField?.encoding === "prose";
  const quotedTypst = format === "typst" && (metadataParent?.type.name === "metadata_title" && findMetadataTitle(source, format)?.kind !== "typst-content" ||
    (metadataParent?.type.name === "metadata_field" && !bracketTypst));
  const proseTypst = format === "typst" && metadataParent && !quotedTypst && ["metadata_title", "metadata_field"].includes(metadataParent.type.name);
  // A nested Quarto value can spell one character with two, and is written again as a whole below.
  const escapedYaml = () => format === "quarto" && metadataParent?.type.name === "metadata_field" &&
    "nested" in (quartoMetadata(source)[metadataParent.attrs.fieldIndex] ?? {});
  // Only replace native bytes accounted for by the visible selection.
  if (quotedTypst ? expected !== encodeMetadataTitle(oldText, { kind: format }) : proseTypst ? decodeTypstProse(expected, 0)?.value !== oldText : !spellsText(expected, oldText, format, source.slice(0, sourceFrom)) && !escapedYaml()) return null;
  let insert, spliceFrom = sourceFrom, spliceExpected = expected, pipes = [];
  if (metadataParent?.type?.name === "metadata_title") {
    const info = findMetadataTitle(source, format);
    insert = info ? encodeMetadataTitle(newText, info) : null;
    if (insert == null) return null;
  } else if (metadataParent?.type?.name === "metadata_field") {
    if (format === "quarto" || format === "markdown") {
      const field = (format === "quarto" ? quartoMetadata(source) : markdownMetadataFields(source))[metadataParent.attrs.fieldIndex];
      if (!field) return null;
      const next = replaceQuartoMetadata(source, field, metadataParent.textContent);
      if (next == null) return null;
      return [minimalChange(source, next)];
    }
    if (bracketTypst) {
      if (format !== "typst" && /[\[\]#\r\n]/.test(newText)) return null;
      insert = format === "typst" ? encodeTypstProse(newText) : newText;
    } else {
      insert = encodeMetadataTitle(newText, { kind: format });
      if (insert == null) return null;
    }
  } else {
    if (!newText) {
      ({ from: sourceFrom, to: sourceTo } = emptiedWrapperRange({ doc: before.doc, from, to: beforeTo, source, range: inner, format }) || inner);
      expected = source.slice(sourceFrom, sourceTo);
      pipes = clearedCellPipes({ doc: before.doc, from, to: beforeTo, source, range: { from: sourceFrom, to: sourceTo } }) || [];
    }
    const boundary = sourceFrom > range.from ? { prefix: "", removePrevious: 0 }
      : typstInlineBoundaryChange(after.doc, from, newText, format, source, sourceFrom);
    spliceFrom = sourceFrom - boundary.removePrevious;
    spliceExpected = source.slice(spliceFrom, sourceTo);
    insert = boundary.prefix + escapeNativeText(newText, format, source.slice(0, spliceFrom));
    if ((format === "markdown" || format === "quarto") && activeMarks(after.doc, from, afterTo).some(mark =>
      mark.attrs?.sourceOpen === "~" || mark.attrs?.sourceOpen === "^")) insert = insert.replaceAll(" ", "\\ ");
  }
  const marks = activeMarks(after.doc, from, afterTo);
  const beforeMarks = [...activeMarks(before.doc, from, beforeTo), ...activeMarks(before.doc, Math.max(0, from - 1), from)];
  const afterMarks = activeMarks(before.doc, beforeTo, Math.min(before.doc.content.size, beforeTo + 1));
  const uncovered = nativeOrder(marks).filter(mark => ![...beforeMarks, ...afterMarks].some(existing => existing.type.name === mark.type.name));
  if (uncovered.length) {
    insert = uncovered.map(mark => markOpen(mark, format)).join("") + insert + [...uncovered].reverse().map(mark => markClose(mark, format)).join("");
  }
  return [{ from: spliceFrom, to: sourceTo, expected: spliceExpected, insert }, ...pipes];
}
const blockType = block => block?.node?.type?.name || block?.node?.type;
function mapBlockAt(map, block) {
  if (!map?.blocks) return null;
  if (Number.isInteger(block.index)) {
    const entry = map.blocks[block.index];
    return entry?.from === block.from && entry?.to === block.to ? entry : null;
  }
  return map.blocks.find(entry => entry.from === block.from && entry.to === block.to) || null;
}
function splitParagraphPlan({ oldChanged, newChanged, source, format, map }) {
  if (oldChanged.length !== 1 || newChanged.length !== 2 ||
      blockType(oldChanged[0]) !== "paragraph" || newChanged.some(block => blockType(block) !== "paragraph")) return null;
  // A break inside a wrapper has to close and reopen it; paragraphBoundaryPlan does that.
  const rightMarks = newChanged[1].node.firstChild?.marks || [];
  if (newChanged[0].node.lastChild?.marks.some(mark => mark.isInSet(rightMarks))) return null;
  const oldText = textOf(oldChanged[0].node);
  const left = textOf(newChanged[0].node), right = textOf(newChanged[1].node);
  if (oldText == null || left == null || right == null) return null;
  const endInsertion = oldText === left && left.length === oldText.length && right.length > 0;
  const removed = oldText.slice(left.length, oldText.length - right.length);
  if (!endInsertion && (!/^[ \t]*$/.test(removed) || oldText !== left + removed + right)) return null;
  const entry = mapBlockAt(map, oldChanged[0]);
  if (!entry) return null;
  const boundary = mapSource(map, oldChanged[0].from + 1 + left.length, 1);
  if (boundary == null || mapVisual(map, boundary, 1) !== oldChanged[0].from + 1 + left.length) return null;
  if (source[boundary - 1] === "\\" || source[boundary] === "\\") return null;
  if (format === "latex" && braceDepth(source.slice(entry.start, boundary)) !== 0) return null;
  const newline = nativeNewline(source);
  const separator = source[boundary - 1] === "\n" || source[boundary] === "\n" ? newline : newline + newline;
  const content = endInsertion ? serializeOneBlock(newChanged[1].node, format) : "";
  if (endInsertion && !content) return null;
  const to = boundary + removed.length;
  // The right half must not start a list or another block.
  const lead = !endInsertion && !rightMarks.length
    ? paragraphStartEscape(source, to, format) : { to, insert: content };
  return [{ from: boundary, to: lead.to, expected: removed + source.slice(to, lead.to), insert: separator + lead.insert }];
}
const PROSE_PARENTS = new Set(["container", "blockquote", "bullet_list", "ordered_list", "list_item"]);
/**
 * Escape a list, heading or other marker that an edit completed at the start of a paragraph, such as
 * the space typed after `-`. A start that the source already spelled bare stays as it is.
 * A blank paragraph has no start yet: its text begins after the newlines that padBlankParagraph added.
 * A blank list starts with its own marker, and blankHeadingPlan escaped its text.
 */
function escapeCompletedMarker({ before, after, source, format, map, window, changes }) {
  if (!["typst", "markdown", "quarto"].includes(format) || window.oldChanged.length !== 1 || window.newChanged.length !== 1) return changes;
  const at = before.doc.content.findDiffStart(after.doc.content);
  if (at == null) return changes;
  const $old = before.doc.resolve(at), $new = after.doc.resolve(at);
  if ($old.parent.type.name !== "paragraph" || $new.parent.type.name !== "paragraph" || $old.start() !== $new.start()) return changes;
  for (let depth = $old.depth - 1; depth > 0; depth--) if (!PROSE_PARENTS.has($old.node(depth).type.name)) return changes;
  let start = mapSource(map, $old.start(), $old.parent.firstChild?.marks.length ? -1 : 1);
  const blank = blankParagraphAt(map, $old.start());
  if (blank && !blank.nested && $old.depth > 1) return changes;
  if (start == null || changes.some(change => change.from < start) || !blank && paragraphStartEscape(source, start, format).insert) return changes;
  const result = applySourceChanges(source, changes);
  if (blank && result != null) start += /^[\r\n]*/.exec(result.slice(start))[0].length;
  const escape = result == null ? null : paragraphStartEscape(result, start, format);
  return escape?.insert ? insertBackslash(changes, escape.to) : changes;
}
/** Add a backslash at offset `at` of the source that the changes give. */
function insertBackslash(changes, at) {
  // The backslash joins the change it touches, because the app refuses two changes at one offset.
  const ordered = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let delta = 0;
  for (const change of ordered) {
    const offset = at - change.from - delta, { insert } = change;
    if (offset < 0) break;
    if (offset <= insert.length) return ordered.map(item => item === change ? { ...change, insert: `${insert.slice(0, offset)}\\${insert.slice(offset)}` } : item);
    delta += insert.length - (change.to - change.from);
  }
  return [...ordered, { from: at - delta, to: at - delta, expected: "", insert: "\\" }];
}
/** Whether `at` is inside a bare link, whose slashes open no comment and whose markers are text. */
const inTypstLink = (text, at) => {
  const start = at && text.lastIndexOf("\n", at - 1) + 1, end = text.indexOf("\n", at);
  return typstLinks(text.slice(start, end < 0 ? text.length : end)).some(link => link.from < at - start && at - start < link.to);
};
/**
 * Keep a slash pair that an edit made in Typst prose, or a slash before a star, from opening a comment.
 * Links keep theirs, and their bare markers, until an edit breaks the link. Calls, raw text, math and other native source keep them too.
 */
function escapeCommentStarts({ source, changes, map, window }) {
  const result = applySourceChanges(source, changes), opener = /\/[/*]/;
  if (result == null || window.newChanged.some(block => /^metadata_/.test(block.node.type.name))) return changes;
  const ordered = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let delta = 0;
  // Each change with the rest of its line, up to the next change.
  const places = ordered.map((change, index) => {
    const start = change.from + delta, end = start + change.insert.length;
    delta += change.insert.length - (change.to - change.from);
    const line = result.indexOf("\n", end), next = ordered[index + 1];
    const to = Math.min(line < 0 ? result.length : line, next ? next.from + delta - 1 : result.length);
    return { change, from: Math.max(0, start - 1), end, to: Math.max(end, to), shift: delta };
  });
  // Almost every edit stops here, without a look at the rest of the document.
  if (!places.some(({ from, to }) => /\/[/*]|[#$*@_]/.test(result.slice(from, to + 1)))) return changes;
  const owners = window.oldChanged.map(block => mapBlockAt(map, block)).filter(entry => Number.isInteger(entry?.start) && Number.isInteger(entry?.end));
  const first = Math.min(result.lastIndexOf("\n", places[0].from) + 1, ...owners.map(entry => entry.start));
  const last = Math.max(places.at(-1).to + 1, ...owners.map(entry => entry.end + delta));
  let prose = result.slice(first, last);
  const hide = text => "\0".repeat(text.length);
  for (const { code, from, to } of scanInlineCode(prose, "typst")) if (code) prose = prose.slice(0, from) + hide(prose.slice(from, to)) + prose.slice(to);
  prose = prose.replace(/#[A-Za-z][\w.-]*\("(?:\\.|[^"\\])*"/g, hide);
  // Prose never reads like the source of an object, whose markers are escaped there.
  const hideNative = node => {
    const native = node.attrs.raw ?? node.attrs.value;
    if (!node.isText && !node.isTextblock && typeof native === "string" && opener.test(native)) prose = prose.replaceAll(native, hide);
  };
  for (const { node } of window.newChanged) { hideNative(node); node.descendants(hideNative); }
  const opens = at => opener.test(result.slice(at, at + 2)) && prose.slice(at - first, at - first + 2) !== "\0\0" &&
    /\\*$/.exec(result.slice(Math.max(0, at - 100), at))[0].length % 2 === 0 && !inTypstLink(result, at);
  const offsets = [];
  for (const { change, from, end, to, shift } of places) {
    for (let at = Math.max(from, (offsets.at(-1) ?? -1) + 1); at < to; at++) {
      const marker = at >= end && /[#$*@_]/.test(result[at]) && prose[at - first] !== "\0" && !inTypstLink(result, at);
      if (!marker && !opens(at) || at >= end && !inTypstLink(source, at - shift)) continue;
      // A star keeps its meaning, and so does a comment that was there: the slash before it is escaped.
      const before = marker || result[at + 1] === "*" || at === end - 1 && map.spans?.some(span => span.from === change.to);
      offsets.push(before ? at : at + 1);
      if (!marker) at++;
    }
  }
  return offsets.reduceRight(insertBackslash, changes);
}
function pendingParagraphPlan({ window, source, format, map, transactions }) {
  const pending = transactions.map(tr => tr.getMeta?.("pendingParagraph")).find(Boolean);
  if (!pending || window.oldChanged.length !== 0 ||
      window.newChanged.length !== 1 || blockType(window.newChanged[0]) !== "paragraph" ||
      window.prefix + window.suffix !== window.oldBlocks.length) return null;
  // The blank paragraph has no source, so all its text was typed or pasted as prose.
  const { node } = window.newChanged[0];
  const prose = node.type.create(node.attrs, escapeProse(node.content.content, format, true));
  const content = serializeOneBlock(prose, format).trimEnd();
  if (!content) return null;
  const newline = nativeNewline(source);
  if (pending.before) {
    const following = window.oldBlocks[window.prefix];
    if (blockType(following) !== "paragraph") return null;
    const entry = mapBlockAt(map, following);
    if (!entry || !Number.isInteger(entry.start)) return null;
    const boundary = entry.start;
    const mappedStart = mapVisual(map, boundary, -1);
    const followsEntryStart = mappedStart === following.from + 1 && mapSource(map, mappedStart, -1) === boundary;
    if ((mappedStart !== following.from && !followsEntryStart) || source[boundary - 1] === "\\") return null;
    return [{ from: boundary, to: boundary, expected: "", insert: content + newline.repeat(2) }];
  }
  if (window.prefix < 1) return null;
  const previous = window.oldBlocks[window.prefix - 1];
  if (["ordered_list", "bullet_list"].includes(blockType(previous))) {
    return afterListPlan({ owner: mapBlockAt(map, previous), oldList: previous.node, nextList: previous.node, paragraph: prose, source, format });
  }
  if (blockType(previous) !== "paragraph" || !mapBlockAt(map, previous)) return null;
  let boundary = mapSource(map, previous.to - 1, -1);
  if (boundary == null || mapVisual(map, boundary, -1) !== previous.to - 1 || source[boundary - 1] === "\\") return null;
  // Styled text or stars that end the paragraph map inside their wrapper.
  const closes = nativeOrder(previous.node.lastChild?.marks || []).reverse().map(mark => markClose(mark, format)).join("");
  if (source.startsWith(closes, boundary)) boundary += closes.length;
  return [{ from: boundary, to: boundary, expected: "", insert: newline.repeat(2) + content }];
}
function braceDepth(source) {
  let depth = 0, slash = false, comment = false;
  for (const char of source) {
    if (comment) { if (char === "\n") comment = false; continue; }
    if (slash) { slash = false; continue; }
    if (char === "\\") { slash = true; continue; }
    if (char === "%") { comment = true; continue; }
    if (char === "{") depth++;
    else if (char === "}") depth--;
  }
  return depth;
}
function joinParagraphPlan({ oldChanged, newChanged, source, format, map }) {
  if (oldChanged.length !== 2 || newChanged.length !== 1 || newChanged[0].node.type.name !== "paragraph" ||
      oldChanged.some(block => block.node.type.name !== "paragraph")) return null;
  const left = textOf(oldChanged[0].node), right = textOf(oldChanged[1].node), joined = textOf(newChanged[0].node);
  if (left == null || right == null || joined == null || (!joined.startsWith(left) || !joined.endsWith(right))) return null;
  const leftEntry = mapBlockAt(map, oldChanged[0]), rightEntry = mapBlockAt(map, oldChanged[1]);
  if (!leftEntry || !rightEntry) return null;
  const leftEnd = mapSource(map, oldChanged[0].to - 1, -1);
  const rightStart = mapSource(map, oldChanged[1].from + 1, 1);
  if (leftEnd == null || rightStart == null || rightStart < leftEnd) return null;
  const expected = source.slice(leftEnd, rightStart);
  if (!hasOnlyWhitespace(expected)) return null;
  const explicitSeam = joined.slice(left.length, joined.length - right.length);
  let seam = explicitSeam;
  if (!seam) {
    const a = [...left].at(-1) || "", b = [...right][0] || "";
    if (/[\p{L}\p{N}]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b)) seam = " ";
  }
  return [{ from: leftEnd, to: rightStart, expected, insert: escapeNativeText(seam, format) }];
}
/** Deleting one styled inline atom removes its source; only the formatting wrappers around a lone escape go too. */
function styledAtomDeletePlan({ before, after, source, format, map, diff }) {
  const { from, beforeTo, afterTo } = diff;
  if (afterTo !== from || beforeTo !== from + 1) return null;
  const atom = before.doc.nodeAt(from);
  if (!atom || !["raw_inline", "literal"].includes(atom.type.name) || !atom.isInline || !atom.marks.length || atom.nodeSize !== 1) return null;
  const sourceFrom = mapSource(map, from, -1), sourceTo = mapSource(map, beforeTo, 1);
  if (sourceFrom == null || sourceTo == null || sourceTo < sourceFrom) return null;
  const expected = source.slice(sourceFrom, sourceTo);
  if (expected !== (atom.attrs.raw ?? atom.attrs.value)) return null;
  const range = { from: sourceFrom, to: sourceTo };
  const widened = escapedCharacter(atom, format) == null ? null
    : emptiedWrapperRange({ doc: before.doc, from, to: beforeTo, source, range, format, marks: atom.marks });
  if (!widened || widened.from === sourceFrom) return [{ ...range, expected, insert: "" }];
  const boundary = typstInlineBoundaryChange(after.doc, from, "", format, source, widened.from);
  const start = widened.from - boundary.removePrevious;
  return [{ from: start, to: widened.to, expected: source.slice(start, widened.to), insert: boundary.prefix }];
}

/**
 * Typing directly beside a styled inline atom. Text with the atom's marks goes inside its wrapper;
 * unmarked text, or text with only its outer marks, goes outside it. Anything else is declined rather than placed on a guessed side.
 */
function styledAtomInsertion({ doc, from, insertedText, insertedMarks, source, format, map, baseFrom }) {
  const $at = doc.resolve(from);
  const styled = node => ["raw_inline", "literal"].includes(node?.type.name) && node.marks.length > 0;
  const followsAtom = styled($at.nodeBefore), precedesAtom = styled($at.nodeAfter);
  // At the right edge of styled Typst prose, the two mapped positions
  // straddle the closing bracket. Preserve the inserted text’s actual mark.
  if (format === "typst" && $at.nodeBefore?.isText && !precedesAtom) {
    const mark = $at.nodeBefore.marks.find(item => item.attrs.sourceClose === "]");
    if (mark && insertedMarks.some(item => item.eq(mark))) {
      const at = mapSource(map, baseFrom, -1);
      if (at != null && source[at] === "]" && mapSource(map, baseFrom, 1) === at + 1) {
        return { changes: [{ from: at, to: at, expected: "", insert: escapeNativeText(insertedText, format) }] };
      }
    }
  }
  if (!followsAtom && !precedesAtom) return null;
  const declined = { reason: "styled-atom-boundary" };
  const sameMark = (a, b) => a.type === b.type && JSON.stringify(a.attrs) === JSON.stringify(b.attrs);
  const sameMarks = (a, b) => a.every(mark => b.some(other => sameMark(mark, other))) && b.every(mark => a.some(other => sameMark(mark, other)));
  if (followsAtom && precedesAtom) {
    // Only between two escapes of one Typst script: touching source rules out a second wrapper.
    const left = $at.nodeBefore, right = $at.nodeAfter;
    const at = mapSource(map, baseFrom, 1);
    if (format !== "typst" || !isScriptEscape(left) || !isScriptEscape(right) ||
        !sameMarks(left.marks, right.marks) || !sameMarks(left.marks, insertedMarks) ||
        at == null || at !== mapSource(map, baseFrom, -1) ||
        !source.slice(0, at).endsWith(left.attrs.value) || !source.startsWith(right.attrs.value, at)) return declined;
    return { changes: [{ from: at, to: at, expected: "", insert: escapeNativeText(insertedText, format) }] };
  }
  const atom = followsAtom ? $at.nodeBefore : $at.nodeAfter;
  const atomFrom = followsAtom ? baseFrom - 1 : baseFrom;
  const sourceFrom = mapSource(map, atomFrom, -1), sourceTo = mapSource(map, atomFrom + 1, 1);
  if (sourceFrom == null || sourceTo == null || source.slice(sourceFrom, sourceTo) !== (atom.attrs.raw ?? atom.attrs.value)) return declined;
  const insert = escapeNativeText(insertedText, format);
  if (sameMarks(atom.marks, insertedMarks)) {
    const at = followsAtom ? sourceTo : sourceFrom;
    return { changes: [{ from: at, to: at, expected: "", insert }] };
  }
  // Leave the atom's own wrappers, and enter those of the text on the other side when it has the typed text's marks.
  const own = nativeOrder(atom.marks), typed = nativeOrder(insertedMarks), beside = followsAtom ? $at.nodeAfter : $at.nodeBefore;
  let shared = 0;
  while (shared < own.length && shared < typed.length && sameMark(own[shared], typed[shared])) shared++;
  if (shared < typed.length && !(beside?.isText && sameMarks(beside.marks, insertedMarks))) return declined;
  const [closed, opened] = followsAtom ? [own, typed] : [typed, own];
  const tokens = closed.slice(shared).reverse().map(mark => markClose(mark, format)).join("") +
    opened.slice(shared).map(mark => markOpen(mark, format)).join("");
  const at = followsAtom ? sourceTo + tokens.length : sourceFrom - tokens.length;
  if (source.slice(followsAtom ? sourceTo : at, followsAtom ? at : sourceFrom) !== tokens) return declined;
  return { changes: [{ from: at, to: at, expected: "", insert }] };
}

function markdownShortcutStepPlan({ before, after, source, format, map, transactions }) {
  if ((format !== "markdown" && format !== "quarto") || transactions?.length !== 1 || transactions[0]?.steps?.length !== 1) return null;
  const transaction = transactions[0], step = transaction.steps[0];
  if (step.jsonID !== "replace") return null;
  const $from = before.doc.resolve(step.from);
  let oldNode, oldStart;
  if ($from.textOffset > 0 && $from.nodeBefore?.isText) {
    oldStart = step.from - $from.textOffset;
    oldNode = before.doc.nodeAt(oldStart);
  } else if ($from.nodeAfter?.isText) {
    oldNode = $from.nodeAfter;
    oldStart = step.from;
  } else if ($from.nodeBefore?.isText) {
    oldNode = $from.nodeBefore;
    oldStart = step.from - oldNode.nodeSize;
  }
  if (!oldNode || step.from < oldStart || step.to > oldStart + oldNode.nodeSize) return null;
  const mark = oldNode.marks.find(item => item.type.name === "link" && /^markdown-shortcut:/.test(item.attrs.sourceId || ""));
  if (!mark) return null;
  const key = mark.attrs.sourceId.slice("markdown-shortcut:".length);
  if (!key || !/^[\p{L}\p{N} _.-]+$/u.test(key)) return null;
  const newStart = transaction.mapping.map(oldStart, -1);
  const newEnd = transaction.mapping.map(oldStart + oldNode.nodeSize, 1);
  const segments = [];
  after.doc.nodesBetween(newStart, newEnd, (node, pos) => {
    if (node.isText && pos >= newStart && pos + node.nodeSize <= newEnd &&
        node.marks.some(item => item.type.name === "link" && item.attrs.sourceId === mark.attrs.sourceId)) {
      segments.push({ from: pos, to: pos + node.nodeSize, text: node.text });
    }
  });
  if (!segments.length || segments[0].from !== newStart || segments.at(-1).to !== newEnd) return null;
  for (let index = 1; index < segments.length; index++) {
    if (segments[index - 1].to !== segments[index].from) return null;
  }
  const newText = segments.map(segment => segment.text).join("");
  if (!newText || /[\r\n]/.test(newText)) return null;
  const range = sourceRangeFor(map, oldStart, oldStart + oldNode.nodeSize);
  if (!range || source.slice(range.from, range.to) !== oldNode.text) return null;
  return [{
    from: range.from,
    to: range.to,
    expected: oldNode.text,
    insert: `${escapeNativeText(newText, format)}][${key}`,
  }];
}

function fixedWidthTableCellSplices(table, start, changes, source) {
  const grid = table.attrs.environment === "markdown-grid-table";
  const ranges = tableCellRanges(table);
  // Letters composed at one place are fitted together.
  return joinChangesAtSameStart(changes).map(change => {
    const cell = ranges.find(r => start + r.from <= change.from && change.to <= start + r.to);
    if (!cell || (!grid && cell.column === table.child(cell.row).childCount - 1)) return change;
    const from = Math.max(start + cell.from, source.lastIndexOf("\n", change.from - 1) + 1);
    const newline = source.indexOf("\n", change.from);
    const end = Math.min(start + cell.to, newline < 0 ? source.length : newline);
    const to = source[end - 1] === "\r" ? end - 1 : end;
    if (change.to > to || /[\r\n]/.test(change.insert)) return null;
    const raw = source.slice(from, to);
    const replacement = source.slice(from, change.from) + change.insert + source.slice(change.to, to);
    // Where wide characters are lined up as Pandoc counts them, the row is shorter than the border and keeps its display width.
    const row = /^.*/.exec(source.slice(source.lastIndexOf("\n", change.from - 1) + 1))[0].trimEnd();
    const gap = hasGridAlignment(table) && row.length !== /^\+.*\+/m.exec(table.attrs.raw)[0].length
      ? displayWidth(raw) - raw.length - displayWidth(replacement) + replacement.length : 0;
    const room = " ".repeat(Math.max(gap, 0)) + raw.slice(Math.max(-gap, 0));
    const fitted = grid ? fitPandocGridCellLine(room, replacement, fitFixedColumnCell) : fitFixedColumnCell(raw, replacement);
    return fitted == null ? null : minimalChange(raw, fitted, from);
  });
}
/**
 * Fit a splice at `pos` to its fixed-width table cell, also in a table inside a container.
 * The cell ranges come from the fresh parse, since those of the live table can be out of date.
 */
function fitFixedWidthCell(changes, pos, source, map) {
  const block = map.blocks.find(entry => entry.from < pos && pos < entry.to);
  const $pos = block?.node.resolve(pos - block.from - 1);
  let depth = $pos?.depth ?? -1;
  while (depth >= 0 && !FIXED_WIDTH_TABLE.test($pos.node(depth).attrs.environment)) depth--;
  if (depth < 0) return changes;
  const table = $pos.node(depth), start = source.lastIndexOf(table.attrs.raw, mapSource(map, pos, 1) ?? changes[0].from);
  // The serializer leaves out text that does not fit, and then no change is in the table.
  const changed = changes.some(change => change.to > start && change.from < start + table.attrs.raw.length);
  const fitted = start < 0 || !changed ? [null] : fixedWidthTableCellSplices(table, start, changes, source);
  return fitted.some(change => !change) ? null : fitted;
}
/** In a grid with alignment colons a row of another width is no table, so fit what any plan changed there, or refuse it all. */
function fitAlignedGrids(changes, transactions, source, map) {
  const maps = [];
  for (const { steps, docs } of transactions) for (const [index, step] of steps.entries()) {
    if (changes?.length && Number.isInteger(step.from) && inAlignedGrid(docs[index].resolve(step.from))) {
      changes = fitFixedWidthCell(changes, new Mapping(maps).invert().map(step.from), source, map);
    }
    maps.push(step.getMap());
  }
  return changes;
}
/** Padding that a shorter cell gains is a change of its own. Otherwise the caret behind the edit maps past it, into the next cell. */
function separatePadding(changes, transactions) {
  const inCell = $pos => $pos.depth > 3 && FIXED_WIDTH_TABLE.test($pos.node(-3).attrs.environment);
  if (!changes || !transactions.some(({ steps, docs }) => steps.some((step, index) =>
    Number.isInteger(step.from) && inCell(docs[index].resolve(step.from))))) return changes;
  return changes.flatMap(change => {
    const text = change.insert.replace(/ +$/, ""), padding = change.insert.slice(text.length);
    return change.expected && padding
      ? [minimalChange(change.expected, text, change.from), { from: change.to, to: change.to, expected: "", insert: padding }] : [change];
  });
}

function sourceChangesForDiff({ before, after, source, format, map, window, transactions, cover = diff => diff }) {
  if (!htmlTablesArePlain(window.newChanged)) return null;
  const blankHeading = blankHeadingPlan({ window, map, source, format, serializeBlock: (node, attrs) => serializeNewBlock(node, attrs, format) });
  if (blankHeading) return blankHeading;
  const emptyDiv = emptyDivDeletion({ before, source, map, transactions });
  if (emptyDiv) return emptyDiv;
  const mathDisplay = mathDisplayPlan({ window, source, format, map });
  if (mathDisplay) return mathDisplay;
  const shortcut = markdownShortcutStepPlan({ before, after, source, format, map, transactions });
  if (shortcut) return shortcut;
  if (format === "quarto" && window.oldChanged.length === 1 && window.newChanged.length === 1) {
    const owner = window.oldChanged[0].node;
    if (owner.childCount && ["raw_block", "quarto_cell"].includes(owner.type.name) &&
        owner.sameMarkup(window.newChanged[0].node)) {
      return quartoCaptionAtomPlan({ ...window, source, map });
    }
    const nested = owner.type.name === "container" ? nestedCellWindow({ before, after, source, map }) : null;
    if (nested) return quartoCaptionAtomPlan({ ...nested, source, map });
  }
  const terminated = changes => format === "latex" ? terminateControlWords(changes, source, map) : changes;
  const exact = terminated(transactionSplices({ before, after, source, format, map, transactions }));
  if (exact && !Array.isArray(exact)) return null;
  if (Array.isArray(exact) && exact.length) {
    const owner = window.oldChanged[0];
    if (window.oldChanged.length === 1 && FIXED_WIDTH_TABLE.test(owner.node.attrs.environment)) {
      const fit = splices => {
        const adjusted = splices && fixedWidthTableCellSplices(owner.node, mapBlockAt(map, owner).start, splices, source);
        return adjusted?.some(change => !change) ? null : adjusted;
      };
      // Text in several styles may fit its column only without them.
      return fit(exact) ?? fit(transactionSplices({ before, after, source, format, map, transactions, plain: true }));
    }
    return guardLatexItems(source, format, exact);
  }
  const diffStart = before.doc.content.findDiffStart(after.doc.content);
  if (diffStart == null) return [];
  const ends = before.doc.content.findDiffEnd(after.doc.content);
  if (!ends) return null;
  let diff = { from: diffStart, beforeTo: ends.a, afterTo: ends.b };
  if (diffStart > ends.a || diffStart > ends.b) {
    const steps = transactions?.length === 1 ? transactions[0].steps : null;
    const step = steps?.length === 1 ? steps[0] : null;
    // Repeated adjacent characters can make findDiffStart/findDiffEnd choose
    // overlapping windows. Only then use the transaction's explicit range;
    // downstream planners still validate ownership and native spelling.
    if (step?.jsonID === "replace" && step.slice?.openStart === 0 && step.slice.openEnd === 0) {
      diff = { from: step.from, beforeTo: step.to, afterTo: step.from + step.slice.size };
    } else if (insideHtmlTable(before.doc, diffStart)) {
      const overlap = diffStart - Math.min(ends.a, ends.b);
      diff = { from: diffStart, beforeTo: ends.a + overlap, afterTo: ends.b + overlap };
    }
  }
  const removedAtom = styledAtomDeletePlan({ before, after, source, format, map, diff });
  if (removedAtom) return guardLatexItems(source, format, terminated(removedAtom));
  const pending = pendingParagraphPlan({ window, source, format, map, transactions });
  if (pending) return pending;
  const split = splitParagraphPlan({ ...window, source, format, map });
  if (split) return split;
  const inline = inlineTextPlan({ before, after, source, format, map, diff: cover(diff) });
  const $at = before.doc.resolve(diff.from);
  if (inline && $at.depth > 3 && FIXED_WIDTH_TABLE.test($at.node(-3).attrs.environment)) {
    // Composed text is fitted as typed text is. Inside a container, text without room still widens the row.
    const fitted = fitFixedWidthCell(inline, diff.from, source, map);
    if (fitted || $at.depth === 4) return fitted;
  }
  if (inline) return guardLatexItems(source, format, terminated(inline));
  const joined = joinParagraphPlan({ ...window, source, format, map });
  if (joined) return joined;
  const boundary = paragraphBoundaryPlan({ before, after, source, format, map, window, transactions, markOpen, markClose, braceDepth, serializeOneBlock });
  if (boundary) return Array.isArray(boundary) ? fitFixedWidthCell(boundary, diff.from, source, map) : boundary;
  const structural = structuralChanges({ before, after, source, format, map, transactions });
  if (structural) return guardLatexItems(source, format, terminated(structural));
  const figureChange = latexFigureLayoutPlan({ source, format, map, window });
  if (figureChange) return figureChange;
  const listExit = listExitPlan({ ...window, source, format, map });
  if (listExit) return listExit;
  if (!htmlTablesAreUnchanged(window)) return null;
  if (losesParagraphs(window)) return null;
  const keptWrapper = neededWrapperPlan({ before, source, format, map, diff });
  if (keptWrapper !== undefined) return keptWrapper && guardLatexItems(source, format, keptWrapper);
  const newChanged = escapeTypedSource({ ...window, after, format, transactions });
  if (!newChanged) return null;
  const bounded = serializeOwnedBlocks({ ...window, newChanged, source, format, map });
  if (bounded?.length) return bounded;
  return null;
}

function mathDisplayPlan({ window, source, format, map }) {
  if (!map.spans?.length || (format !== "latex" && format !== "typst") || window.oldChanged.length !== 1) return null;
  const oldBlock = window.oldChanged[0], oldNode = oldBlock.node;
  if (oldNode.type?.name !== "math_display" || typeof oldNode.attrs?.raw !== "string") return null;
  const entry = mapBlockAt(map, oldBlock);
  if (!entry || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) || entry.start > entry.end) return null;
  const relevantSpans = (map.spans || []).filter(span => span.from < entry.end && span.to > entry.start);
  if (!relevantSpans.length) return null;
  const projection = projectComments(source, format);
  const projectedStart = entry.projectedStart ?? projection.toProjected(entry.start);
  const projectedEnd = entry.projectedEnd ?? projection.toProjected(entry.end);
  if (!Number.isInteger(projectedStart) || !Number.isInteger(projectedEnd) || projectedEnd < projectedStart ||
      projection.text.slice(projectedStart, projectedEnd) !== oldNode.attrs.raw ||
      source.slice(entry.start, entry.end) === "") return null;

  if (window.newChanged.length === 0) {
    const comments = relevantSpans;
    if (comments.some(span => span.from < entry.start || span.to > entry.end || span.to < span.from)) return null;
    const newline = nativeNewline(source);
    const changes = [];
    let cursor = entry.start;
    // Only splice the gaps between comments. LaTeX comment spans already
    // include their line ending, while Typst line comments stop before it.
    let separator = "";
    for (const span of comments) {
      if (cursor < span.from || separator) {
        changes.push({ from: cursor, to: span.from, expected: source.slice(cursor, span.from), insert: separator });
      }
      cursor = span.to;
      separator = source[cursor - 1] === "\n" ? "" : newline;
    }
    if (cursor < entry.end || separator) {
      changes.push({ from: cursor, to: entry.end, expected: source.slice(cursor, entry.end), insert: separator });
    }
    return changes.length ? changes : null;
  }
  if (window.newChanged.length !== 1 || window.newChanged[0].node.type?.name !== "math_display") return null;
  const nextRaw = serializeOneBlock(window.newChanged[0].node, format);
  if (typeof nextRaw !== "string") return null;
  const projectedChange = minimalChange(oldNode.attrs.raw, nextRaw, projectedStart);
  if (!projectedChange || !projectedChange.expected && !projectedChange.insert) return null;
  const crossing = projection.spans.find(span => projectedChange.from < span.at && projectedChange.to > span.at);
  if (crossing) return hiddenCommentFailure(crossing);
  const from = projection.toNative(projectedChange.from, 1);
  const to = projection.toNative(projectedChange.to, -1);
  if (from == null || to == null || to < from || source.slice(from, to) !== projectedChange.expected) return null;
  return [{ ...projectedChange, from, to }];
}

function latexFigureLayoutPlan({ source, format, map, window }) {
  if (format !== "latex" || window.oldChanged.length !== 1) return null;
  const oldBlock = window.oldChanged[0], oldNode = oldBlock.node;
  if (oldNode.type?.name !== "figure" || !oldNode.attrs?.figureLayout || typeof oldNode.attrs.raw !== "string") return null;
  const entry = mapBlockAt(map, oldBlock);
  const projection = projectComments(source, "latex");
  const projectedStart = entry && projection.toProjected(entry.start);
  const projectedEnd = entry && projection.toProjected(entry.end);
  if (!entry || projectedStart == null || projectedEnd == null ||
      projection.text.slice(projectedStart, projectedEnd) !== oldNode.attrs.raw) return null;
  // A figure can be removed only as one complete, source-owned block.
  if (window.newChanged.length === 0) {
    const to = entry.end + (source.slice(entry.end).match(/^[ \t]*\r?\n/)?.[0].length || 0);
    return [{ from: entry.start, to, expected: source.slice(entry.start, to), insert: "" }];
  }
  if (window.newChanged.length !== 1 || window.newChanged[0].node.type?.name !== "figure") return null;
  const next = window.newChanged[0].node;
  if (next.attrs.raw !== oldNode.attrs.raw && typeof next.attrs.raw === "string") {
    const change = minimalChange(oldNode.attrs.raw, serializeOneBlock(next, "latex"), projectedStart);
    if (!change) return null;
    const from = projection.toNative(change.from, 1), to = projection.toNative(change.to, -1);
    if (from == null || to == null || from > to || source.slice(from, to) !== change.expected) return null;
    return [{ ...change, from, to }];
  }
  if (next.attrs.figureLayout !== oldNode.attrs.figureLayout || next.childCount !== oldNode.childCount ||
      !Array.isArray(oldNode.attrs.captionRanges) || oldNode.attrs.captionRanges.length !== oldNode.childCount) return null;
  if (JSON.stringify({ ...oldNode.attrs, raw: null, original: null }) !==
      JSON.stringify({ ...next.attrs, raw: null, original: null })) return null;
  const changes = [];
  for (let index = 0; index < oldNode.childCount; index++) {
    const [from, to] = oldNode.attrs.captionRanges[index] || [];
    if (!Number.isInteger(from) || !Number.isInteger(to) || to < from || to > oldNode.attrs.raw.length) return null;
    const oldCaption = serializeOneBlock(oldNode.child(index), "latex");
    const nextCaption = serializeOneBlock(next.child(index), "latex");
    if (oldNode.attrs.raw.slice(from, to) !== oldCaption) return null;
    if (oldCaption !== nextCaption) {
      const nativeFrom = projection.toNative(projectedStart + from, 1);
      const nativeTo = projection.toNative(projectedStart + to, -1);
      if (nativeFrom == null || nativeTo == null || source.slice(nativeFrom, nativeTo) !== oldCaption) return null;
      changes.push({ from: nativeFrom, to: nativeTo, expected: oldCaption, insert: nextCaption });
    }
  }
  return changes.length ? changes : null;
}

function sourceRangeFor(map, from, to, assoc = null) {
  const blank = from === to ? blankParagraphAt(map, from) : null;
  if (blank) return { from: blank.offset, to: blank.offset };
  const insertionAssoc = from === to && map.spans?.some(span => span.to === mapSource(map, from, 1)) ? assoc ?? 1 : null;
  const sourceFrom = mapSource(map, from, insertionAssoc ?? 1);
  const sourceTo = mapSource(map, to, insertionAssoc ?? -1);
  if (sourceFrom == null || sourceTo == null || sourceTo < sourceFrom ||
      mapVisual(map, sourceFrom, insertionAssoc ?? 1) !== from || mapVisual(map, sourceTo, insertionAssoc ?? -1) !== to) return null;
  return { from: sourceFrom, to: sourceTo };
}
function typstInlineBoundaryChange(doc, pos, text, format, source, sourceAt) {
  if (format !== "typst") return { prefix: "", removePrevious: 0 };
  const previous = doc.resolve(pos).nodeBefore;
  const next = /^[\p{L}\p{N}_]/u.test(text || "") ? text : doc.resolve(pos).nodeAfter?.text || "";
  if (previous?.type.name !== "raw_inline" && previous?.type.name !== "literal" && previous?.type.name !== "citation") return { prefix: "", removePrevious: 0 };
  const expression = previous.type.name === "raw_inline" && /^#[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(previous.attrs?.value || "");
  const literal = previous.type.name === "literal" && /^#(?:sym|emoji)\.[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test((previous.attrs?.raw || "").replace(/;$/, ""));
  const reference = previous.type.name === "citation" && previous.attrs?.raw?.startsWith("@");
  if (!expression && !literal && !reference) return { prefix: "", removePrevious: 0 };
  const separator = expression || literal ? ";" : "\\";
  const hasSeparator = source?.[sourceAt - 1] === separator;
  if (literal) {
    if (hasSeparator) return { prefix: "", removePrevious: 0 };
    if (/^[\p{L}\p{N}_]/u.test(next)) return { prefix: ";", removePrevious: 0 };
    return { prefix: "", removePrevious: 0 };
  }
  if (!/^[\p{L}\p{N}_]/u.test(next)) return { prefix: "", removePrevious: hasSeparator ? 1 : 0 };
  if (hasSeparator) return { prefix: "", removePrevious: 0 };
  return { prefix: separator, removePrevious: 0 };
}
function markedTextPlan({ source, format, map, from, to, oldMarks, newMarks, oldText }) {
  const range = sourceRangeFor(map, from, to);
  if (!range) return null;
  const replacement = wrapperChange({ source, from: range.from, to: range.to, oldMarks, newMarks, text: oldText, format });
  return replacement ? [replacement] : null;
}
/**
 * Text whose runs differ in style, such as a pasted `a **b** c`: each run keeps its own marks. Wrappers around the
 * place that some run lacks are closed before the text and opened again after it. Null where the format cannot
 * spell that. The text is then saved plain, and the refresh after a paste shows it plain.
 */
function styledRunsChange({ before, after, tr, step, range, source, format, map, from, to }) {
  const runs = step.slice.content.content, { doc } = before, { schema } = doc.type;
  if (runs.length < 2) return null;
  const around = pos => {
    const { nodeBefore, nodeAfter } = doc.resolve(pos);
    return nodeBefore && nodeAfter ? nativeOrder(nodeBefore.marks.filter(mark => mark.isInSet(nodeAfter.marks))) : [];
  };
  const left = around(from), right = around(to), has = (marks, mark) => marks.some(other => other.type === mark.type);
  if ([...left, ...right].some(mark => !FORMATTING_MARKS.has(mark.type.name))) return null;
  let shared = 0;
  while (left[shared] && right[shared]?.eq(left[shared]) && runs.every(run => has(run.marks, left[shared]))) shared++;
  const kept = left.slice(0, shared);
  // One wrapper spans adjacent runs that share a mark, so the mark that reaches furthest is outermost.
  // Spaces at its ends stay outside, because Markdown emphasis cannot start or end with one.
  const own = runs.map(run => run.marks.filter(mark => !has(kept, mark)));
  const shares = (mark, index) => Boolean(own[index] && mark.isInSet(own[index]));
  const span = (mark, index) => {
    let first = index, last = index;
    while (shares(mark, first - 1)) first--;
    while (shares(mark, last + 1)) last++;
    return { first, last, size: last - first };
  };
  // A Markdown `*` would join the `**` of bold that covers other text. Over the same text, `***` is right.
  const underscored = (mark, index) => {
    if (format !== "markdown" && format !== "quarto" || mark.type.name !== "em" || mark.attrs.sourceOpen) return false;
    const { first, last } = span(mark, index);
    return own.slice(first, last + 1).some((marks, offset) => marks.some(other => {
      const bold = other.type.name === "strong" && span(other, first + offset);
      return bold && (bold.first !== first || bold.last !== last);
    }));
  };
  const spell = (mark, sourceOrder, index) => mark.type.create({ ...mark.attrs, sourceOrder,
    ...(underscored(mark, index) ? { sourceOpen: "_", sourceClose: "_" } : {}) });
  const content = runs.flatMap((run, index) => {
    const marks = [...own[index]].sort((a, b) => span(b, index).size - span(a, index).size);
    const within = neighbours => marks.map((mark, order) => neighbours.every(at => shares(mark, at)) ? spell(mark, order, index) : null).filter(Boolean);
    const [, lead, text, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text);
    return [[lead, within(text ? [index - 1] : [index - 1, index + 1])], [text, within([])], [trail, within([index + 1])]]
      .filter(([value]) => value).map(([value, styles]) => schema.text(value, styles));
  });
  const outside = (pos, at) => outsideWrappers({ doc, pos, at, marks: kept, source, format });
  const text = step.slice.content.textBetween(0, step.slice.content.size);
  const { prefix, removePrevious } = typstInlineBoundaryChange(tr.doc, step.from, text, format, source, range.from);
  const start = outside(from, range.from) - removePrevious, end = outside(to, range.to);
  const closing = left.slice(shared).reverse(), opening = right.slice(shared);
  let spliceFrom = start, spliceTo = end;
  if (closing.length) while (/[ \t]/.test(source[spliceFrom - 1] || "")) spliceFrom--;
  if (opening.length) while (/[ \t]/.test(source[spliceTo] || "")) spliceTo++;
  // A wrapper with only blanks on one side would be left empty there.
  if (closing.length && source.endsWith(markOpen(closing[0], format), spliceFrom) ||
      opening.length && source.startsWith(markClose(opening.at(-1), format), spliceTo)) return null;
  const closes = closing.map(mark => markClose(mark, format)).join(""), opens = opening.map(mark => markOpen(mark, format)).join("");
  // The letter in front keeps the serializer from escaping a marker, which escapeCompletedMarker does.
  const native = serializeOneBlock(schema.nodes.paragraph.create({ format }, [schema.text("x"), ...escapeProse(content, format)]), format).slice(1);
  const splice = (at, until, insert) => ({ from: at, to: until, expected: source.slice(at, until), insert });
  const change = splice(spliceFrom, spliceTo, closes + source.slice(spliceFrom, start) + prefix + native + source.slice(end, spliceTo) + opens);
  if (format === "latex") return change;
  // Typst reads a star or underscore between two letters as text.
  if (format === "typst" && /[\p{L}\p{N}][*_]+[\p{L}\p{N}]/u.test(source.slice(Math.max(0, spliceFrom - 2), spliceFrom) + change.insert + source.slice(spliceTo, spliceTo + 2))) return null;
  // A delimiter that does not work in its place would show as text.
  const shown = item => {
    const result = applySourceChanges(source, padBlankParagraph({ changes: [item], before, after, map, source, format }));
    const parsed = result == null ? null : schema.nodeFromJSON(parse(result, format));
    return parsed?.textBetween(0, parsed.content.size, "\n", leaf => escapedCharacter(leaf, format) ?? "\ufffc");
  };
  return shown(change) === shown(splice(range.from - removePrevious, range.to, prefix + escapeNativeText(text, format, ""))) ? change : null;
}
// Split the appended transaction that trims list-table cells, which deletes one
// space per step, into one entry per step. Every other transaction is unchanged.
function singleStepTransactions(transactions) {
  const result = [];
  for (const tr of transactions) {
    if (tr?.getMeta?.(LIST_TABLE_TRIM)) {
      tr.steps.forEach((step, index) => result.push({
        before: tr.docs[index], doc: tr.docs[index + 1] || tr.doc, steps: [step],
        mapping: new Mapping([step.getMap()]), getMeta: key => tr.getMeta(key),
      }));
    } else result.push(tr);
  }
  return result;
}
function transactionSplices({ before, after, source, format, map, transactions, plain = false }) {
  if (!transactions?.length) return null;
  let currentDoc = before.doc;
  const baseToCurrent = new Mapping();
  const changes = [];
  for (const tr of singleStepTransactions(transactions)) {
    if (!tr?.doc || !tr.mapping || !tr.before?.eq?.(currentDoc) || tr.steps?.length !== 1) return null;
    const step = tr.steps[0];
    const stepName = step.jsonID || "";
    const inverse = baseToCurrent.invert();
    const insertedText = stepName === "replace" && step.from === step.to && step.slice?.openStart === 0 && step.slice.openEnd === 0
      ? step.slice.content.textBetween(0, step.slice.content.size, "\n", "\ufffc") : "";
    const boundary = insertedText && !insertedText.includes("\ufffc")
      ? styledAtomInsertion({ doc: currentDoc, from: step.from, insertedText, insertedMarks: activeMarks(tr.doc, step.from, step.from + step.slice.size), source, format, map, baseFrom: inverse.map(step.from, 1) })
      : null;
    if (boundary?.reason) return boundary;
    if (boundary) changes.push(...boundary.changes);
    else if (format === "latex" && stepName === "replace" && step.slice?.openStart === 0 && step.slice.openEnd === 0 && step.from < step.to && (() => {
      const oldNode = currentDoc.nodeAt(step.from);
      const replacement = step.slice.content.childCount === 1 ? step.slice.content.firstChild : null;
      return oldNode?.type.name === "math_inline" && step.to === step.from + oldNode.nodeSize && replacement?.type.name === "math_inline";
    })()) {
      const oldNode = currentDoc.nodeAt(step.from), newNode = step.slice.content.firstChild;
      const basePos = inverse.mapResult(step.from, -1);
      if (basePos.deleted || oldNode.marks.length !== newNode.marks.length || oldNode.marks.some((mark, i) => !mark.eq(newNode.marks[i]))) return null;
      const attrs = oldNode.attrs || {}, next = newNode.attrs || {};
      const sameExceptValue = Object.keys(attrs).every(key => key === "value" || attrs[key] === next[key]) &&
        Object.keys(next).every(key => key === "value" || attrs[key] === next[key]);
      const raw = attrs.raw;
      if (!sameExceptValue || typeof raw !== "string" || attrs.value !== attrs.originalValue ||
          typeof next.value !== "string" || next.value === attrs.value || /[\r\n]/.test(next.value)) return null;
      const range = sourceRangeFor(map, basePos.pos, basePos.pos + oldNode.nodeSize);
      if (!range || source.slice(range.from, range.to) !== raw) return null;
      let insert;
      if (raw.startsWith("\\(") && raw.endsWith("\\)")) {
        if (next.value.includes("\\)")) return null;
        insert = `\\(${next.value}\\)`;
      } else {
        const delimiter = raw.startsWith("$$") && raw.endsWith("$$") ? "$$" : raw.startsWith("$") && raw.endsWith("$") ? "$" : null;
        if (!delimiter || next.value.includes(delimiter)) return null;
        insert = `${delimiter}${next.value}${delimiter}`;
      }
      changes.push({ from: range.from, to: range.to, expected: raw, insert });
    }
    else if (stepName === "replace" && step.slice && step.slice.openStart === 0 && step.slice.openEnd === 0) {
      const oldParent = inlineParent(currentDoc, step.from);
      // Metadata uses the literal encoder in inlineTextPlan, including escaped quotes.
      if (oldParent?.type.name === "metadata_field" || oldParent?.type.name === "metadata_title") return null;
      const oldEndParent = inlineParent(currentDoc, step.to);
      const insertedSize = step.slice.size;
      const newParent = inlineParent(tr.doc, step.from);
      const newEndParent = inlineParent(tr.doc, step.from + insertedSize);
      if (!oldParent || oldParent !== oldEndParent || !newParent || newParent !== newEndParent ||
          !noAtoms(tr.doc, step.from, step.from + insertedSize)) return null;
      const assoc = step.from === step.to ? (tr.getMeta?.("sourceAssoc") ?? tr.getMeta?.("nativeAssoc") ?? 1) : null;
      const baseFromResult = inverse.mapResult(step.from, assoc ?? 1);
      const baseToResult = inverse.mapResult(step.to, assoc ?? -1);
      if (baseFromResult.deleted || baseToResult.deleted) return null;
      const baseFrom = baseFromResult.pos, baseTo = baseToResult.pos;
      let range = sourceRangeFor(map, baseFrom, baseTo, assoc);
      if (!range) return null;
      const oldMarks = activeMarks(currentDoc, step.from, step.to);
      const newMarks = activeMarks(tr.doc, step.from, step.from + insertedSize);
      // The range is adjusted in this order, and each edge moves for one reason only:
      // 1. outsideWrappers passes the tokens of neighbours whose marks the edited text does not have;
      // 2. emptyCellOffset places text typed into an empty Markdown or Typst cell, which has no neighbours
      //    (a LaTeX cell's padding is already split in the map);
      // 3. insideWrappers passes the edited text's own tokens where an atom beside it holds the edge;
      // 4. emptiedWrapperRange takes in the tokens of the deleted text's own marks;
      // 5. clearedCellPipes reads the final range and adds separate splices.
      // The source still spells the batch's first document, so neighbours are read there.
      const editedMarks = step.from === step.to ? newMarks : activeMarks(before.doc, baseFrom, baseTo);
      const outside = (pos, at) => outsideWrappers({ doc: before.doc, pos, at, marks: editedMarks, source, format });
      range = { from: outside(baseFrom, range.from), to: outside(baseTo, range.to) };
      if (step.from === step.to && !insideHtmlTable(currentDoc, step.from)) {
        const at = emptyCellOffset({ doc: currentDoc, pos: step.from, basePos: baseFrom, source, at: range.from, format, map });
        if (at !== range.from) range = { from: at, to: at };
      }
      const edge = range.from;
      // A batch that also inserts is planned as one net change.
      if (!insideHtmlTable(currentDoc, step.from) && (step.from === step.to || transactions.length === 1 || transactions.every(item => item.steps.every(({ slice }) => slice && !slice.size)))) {
        range = insideWrappers({ doc: before.doc, from: baseFrom, to: baseTo, range, marks: editedMarks, inserted: insertedSize ? newMarks : null, source, format });
      }
      const oldText = visibleInlineText(currentDoc, step.from, step.to, format);
      const newText = step.slice.content.textBetween(0, step.slice.content.size, "\n", "\ufffc");
      const expected = source.slice(range.from, range.to);
      const html = htmlCellChange(currentDoc, step.from, source, range, oldText, newText);
      // A batch in a cell is planned as one net change, so its pieces are checked together.
      if (html === null || html && transactions.length > 1 || !html && !spellsText(expected, oldText, format, source.slice(0, range.from)) || oldText.includes("\ufffc") || newText.includes("\ufffc")) return null;
      const styled = !plain && !html && currentDoc === before.doc
        ? styledRunsChange({ before, after, tr, step, range, source, format, map, from: baseFrom, to: baseTo }) : null;
      let insert;
      if (html) changes.push(html);
      else if (styled) changes.push(styled);
      else if (oldText === newText && noAtoms(currentDoc, step.from, step.to)) {
        const change = markedTextPlan({ source, format, map, from: baseFrom, to: baseTo, oldMarks, newMarks, oldText });
        if (change) changes.push(...change);
      } else {
        if (!newText) {
          const widened = emptiedWrapperRange({ doc: currentDoc, from: step.from, to: step.to, source, range, format });
          const pipes = clearedCellPipes({ doc: currentDoc, from: step.from, to: step.to, source, range: widened || range });
          // Earlier deletions in this batch may hold the rest of the wrapper or cell; plan the net change instead.
          if ((!widened || !pipes) && transactions.length > 1) return null;
          range = widened || range;
          changes.push(...(pipes || []));
        }
        // An opening token already separates the text from an expression before it.
        const boundary = range.from > edge ? { prefix: "", removePrevious: 0 }
          : typstInlineBoundaryChange(tr.doc, step.from, newText, format, source, range.from);
        const spliceFrom = range.from - boundary.removePrevious;
        const expectedSplice = source.slice(spliceFrom, range.to);
        insert = boundary.prefix + escapeNativeText(newText, format, source.slice(0, spliceFrom));
        if ((format === "markdown" || format === "quarto") && newMarks.some(mark =>
          mark.attrs?.sourceOpen === "~" || mark.attrs?.sourceOpen === "^")) insert = insert.replaceAll(" ", "\\ ");
        const beforeMarks = activeMarks(currentDoc, Math.max(0, step.from - 1), step.from);
        const afterMarks = activeMarks(currentDoc, step.to, Math.min(currentDoc.content.size, step.to + 1));
        const uncovered = nativeOrder(newMarks).filter(mark => !(range.covered || [...oldMarks, ...beforeMarks, ...afterMarks]).some(existing => existing.type.name === mark.type.name));
        if (uncovered.length) insert = uncovered.map(mark => markOpen(mark, format)).join("") + insert + [...uncovered].reverse().map(mark => markClose(mark, format)).join("");
        changes.push({ from: spliceFrom, to: range.to, expected: expectedSplice, insert });
      }
    } else if ((stepName === "addMark" || stepName === "removeMark") && step.mark && !insideHtmlTable(currentDoc, step.from)) {
      const baseFrom = inverse.map(step.from, 1), baseTo = inverse.map(step.to, -1);
      const oldMarks = activeMarks(currentDoc, step.from, step.to);
      const newMarks = activeMarks(tr.doc, step.from, step.to);
      const oldText = currentDoc.textBetween(step.from, step.to, "\n", leaf => proseAtomSource(leaf) ?? "\ufffc");
      const change = markedTextPlan({ source, format, map, from: baseFrom, to: baseTo, oldMarks, newMarks, oldText });
      if (!change) return null;
      changes.push(...change);
    } else {
      return null;
    }
    baseToCurrent.appendMapping(tr.mapping);
    currentDoc = tr.doc;
  }
  if (!currentDoc.eq(after.doc)) return null;
  if (!changes.length) return null;
  return changes;
}

function serializeOneBlock(node, format) {
  return serialize({ type: "doc", attrs: { prefix: "", suffix: "", source: null, original: null, format }, content: [asJSON(node)] }, format);
}
/**
 * Delete a range with the wrappers it empties, but leave one of them, empty, where a command would take the text after it.
 * Serializing would drop them all. Returns undefined when nothing has to stay, and null when no wrapper can.
 */
function neededWrapperPlan({ before, source, format, map, diff: { from, beforeTo, afterTo } }) {
  if (afterTo !== from || !commandTakesNext(before.doc, from, beforeTo, format)) return undefined;
  const { nodeBefore, nodeAfter: first } = before.doc.resolve(from), { nodeBefore: last, nodeAfter } = before.doc.resolve(beforeTo);
  const emptied = node => nativeOrder(node.marks.filter(mark => ![nodeBefore, nodeAfter].some(other => other && mark.isInSet(other.marks))));
  const wrappers = [];
  before.doc.nodesBetween(from, beforeTo, node => { if (node.isInline) wrappers.push(...emptied(node)); });
  if (!wrappers.length) return undefined;
  // A wrapper that reaches past one end only would lose one of its two tokens.
  const staysBeside = mark => [nodeBefore, nodeAfter].filter(other => other && mark.isInSet(other.marks)).length === 1;
  if ([first, last].some(node => node.marks.some(staysBeside))) return null;
  // `{\bf }` would itself be taken, and `_` would extend a Typst name.
  const kept = wrappers.find(mark => (format === "latex" ? /^\\/ : /^[#*]/).test(markOpen(mark, format)));
  let start = mapSource(map, from, 1), end = mapSource(map, beforeTo, -1);
  if (!kept || start == null || end == null) return null;
  for (const open of emptied(first).reverse().map(mark => markOpen(mark, format))) if (source.endsWith(open, start)) start -= open.length;
  for (const close of emptied(last).reverse().map(mark => markClose(mark, format))) if (source.startsWith(close, end)) end += close.length;
  return start < end ? [{ from: start, to: end, expected: source.slice(start, end), insert: markOpen(kept, format) + markClose(kept, format) }] : null;
}
/** Native source for a block that has none yet: its typed text is escaped. */
const serializeNewBlock = (node, attrs, format) => serializeOneBlock(newBlock(node, attrs, format), format);
function newBlock(node, attrs, format) {
  const content = node.isTextblock ? escapeProse(node.content.content, format, node.type.name === "paragraph")
    : node.content.content.map(child => newBlock(child, {}, format));
  return node.type.create({ ...attrs, format }, content);
}
/** The serializers drop paragraphs added to a figure and join those added to a list item. A replaced figure has its own source. */
function losesParagraphs({ oldChanged, newChanged }) {
  const count = blocks => {
    const figures = [];
    let extra = 0, items = 0;
    const visit = node => {
      if (node.type.name === "figure") figures.push(node);
      if (node.type.name !== "list_item") return;
      items++;
      extra--;
      node.forEach(child => { if (child.type.name === "paragraph") extra++; });
    };
    for (const { node } of blocks) { visit(node); node.descendants(visit); }
    return { figures, extra, items };
  };
  const before = count(oldChanged), after = count(newChanged);
  return before.figures.length === after.figures.length && before.figures.some((figure, index) =>
    figure.childCount !== after.figures[index].childCount && figure.attrs.raw === after.figures[index].attrs.raw) ||
    after.items >= before.items && after.extra > before.extra;
}
/**
 * The LaTeX and Typst block renderers take text as native source, so escape what was just typed
 * before they see it. Returns null when the typed range cannot be located in the new document.
 * LaTeX cells and plain Typst cells are left alone: serializeCell escapes their text, once.
 */
function escapeTypedSource({ newChanged, after, format, transactions }) {
  if (format !== "latex" && format !== "typst") return newChanged;
  const steps = (transactions || []).flatMap(tr => tr.steps || []);
  const special = node => node.isText && escapeNativeText(node.text, format) !== node.text;
  const maps = (transactions || []).flatMap(tr => tr.mapping?.maps || []);
  const cellEscapes = pos => {
    const $pos = after.doc.resolve(pos);
    return Array.from({ length: $pos.depth }, (_, depth) => $pos.node(depth + 1))
      .some(node => node.type.name === "table_cell" && (format === "latex" || !cellHasComplexInline(node)));
  };
  if (!steps.some((step, index) => step.jsonID === "replace" && !step.slice.openStart && !step.slice.openEnd &&
      step.slice.content.content.some(special) && !cellEscapes(new Mapping(maps.slice(index + 1)).map(step.from, -1)))) return newChanged;
  if (steps.length !== 1) return null;
  const { from, slice } = steps[0];
  let typed = slice.content;
  const { nodeBefore } = after.doc.resolve(from), beside = nodeBefore?.text ?? nodeBefore?.attrs.value ?? "";
  typed.forEach((node, _offset, index) => {
    if (special(node)) typed = typed.replaceChild(index, after.doc.type.schema.text(escapeNativeText(node.text, format, index ? "" : beside), node.marks));
  });
  const doc = after.doc.replace(from, from + slice.size, new Slice(typed, 0, 0));
  return newChanged.map(block => block.from <= from && from < block.to ? { ...block, node: doc.nodeAt(block.from) } : block);
}
function serializeOwnedBlocks({ oldChanged, newChanged, source, format, map }) {
  if (!oldChanged.length || oldChanged.length !== newChanged.length) return null;
  if (oldChanged.some(block => block.node.type?.name === "metadata_title")) {
    if (!["markdown", "quarto"].includes(format) || oldChanged.length !== 1 || newChanged.length !== 1 || newChanged[0].node.type?.name !== "metadata_title") return null;
    const prefix = metadataPrefix(source, format);
    const info = findMetadataTitle(prefix, format);
    if (!info) return null;
    const title = asJSON(newChanged[0].node);
    title.attrs = { ...title.attrs, originalValue: info.value };
    const updated = { type: "doc", attrs: { prefix, suffix: "", source: null, original: null, format }, content: [title] };
    try {
      const nextPrefix = serialize(updated, format);
      if (typeof nextPrefix !== "string") return null;
      if (nextPrefix === prefix) return [];
      const change = minimalChange(prefix, nextPrefix);
      if (change.from < info.from || change.to > info.to) return null;
      return [change];
    } catch {
      return null;
    }
  }
  const changes = [];
  for (let i = 0; i < oldChanged.length; i++) {
    const oldBlock = oldChanged[i], newBlock = newChanged[i];
    if (!sameNodeType(oldBlock.node, newBlock.node)) return null;
    const entry = mapBlockAt(map, oldBlock);
    if (!entry || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) || entry.start < 0 || entry.end < entry.start || entry.end > source.length) return null;
    const oldSource = source.slice(entry.start, entry.end);
    const beforeNative = serializeOneBlock(oldBlock.node, format);
    if (beforeNative !== oldSource) return null;
    const afterNative = serializeOneBlock(styledAtomsAsText(newBlock.node), format);
    if (afterNative === oldSource) continue;
    const change = minimalChange(oldSource, afterNative, entry.start);
    if (!change.expected && !change.insert) continue;
    changes.push(change);
  }
  return changes.length ? changes : null;
}

function flatCaption(node) {
  if (node?.type?.name !== "paragraph" || node.childCount > 1) return null;
  if (!node.childCount) return "";
  const text = node.firstChild;
  return text.isText && text.marks.length === 0 ? text.text : null;
}

/** An edit of the captions of one cell in a container, with the source range of that cell. */
function nestedCellWindow({ before, after, source, map }) {
  const from = before.doc.content.findDiffStart(after.doc.content);
  if (from == null) return null;
  const $from = before.doc.resolve(from);
  let depth = $from.depth;
  while (depth > 1 && $from.node(depth).type.name !== "quarto_cell") depth--;
  if (depth < 2) return null;
  const node = $from.node(depth), pos = $from.before(depth), next = after.doc.nodeAt(pos);
  if (!next || !node.sameMarkup(next) || before.doc.content.findDiffEnd(after.doc.content).a > pos + node.nodeSize) return null;
  const raw = serializeOneBlock(node, "quarto"), [first] = quartoVisibleTextFields(raw);
  const at = mapSource(map, pos + 2, 1), start = first && at != null ? at - first.from : -1;
  if (start < 0 || !source.startsWith(raw, start)) return null;
  return { oldChanged: [{ node }], newChanged: [{ node: next }], entry: { start, end: start + raw.length } };
}

/** The changed middle of a caption. The common end comes first, which keeps the caret right beside a repeated letter. */
function captionChange(before, after, start) {
  const old = [...before], next = [...after], shorter = Math.min(old.length, next.length);
  let tail = 0, head = 0;
  while (tail < shorter && old.at(-1 - tail) === next.at(-1 - tail)) tail++;
  while (head < shorter - tail && old[head] === next[head]) head++;
  const from = start + old.slice(0, head).join("").length, expected = old.slice(head, old.length - tail).join("");
  return { from, to: from + expected.length, expected, insert: next.slice(head, next.length - tail).join("") };
}

function quartoCaptionAtomPlan({ oldChanged, newChanged, source, map, entry = mapBlockAt(map, oldChanged[0]) }) {
  const oldNode = oldChanged[0].node, newNode = newChanged[0].node;
  const raw = oldNode.type.name === "quarto_cell" ? serializeOneBlock(oldNode, "quarto") : oldNode.attrs.value;
  if (!entry || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) || source.slice(entry.start, entry.end) !== raw) return null;
  if (oldNode.type.name === "quarto_cell") {
    const fields = quartoVisibleTextFields(raw);
    if (!fields.length || fields.length !== oldNode.childCount || fields.length !== newNode.childCount) return null;
    const oldValues = fields.map(field => field.value);
    const newValues = Array.from({ length: newNode.childCount }, (_, index) => flatCaption(newNode.child(index)));
    if (newValues.some(value => value == null) || oldValues.some((value, index) => flatCaption(oldNode.child(index)) !== value) ||
        newValues.every((value, index) => value === oldValues[index])) return null;
    const changes = [];
    for (let index = 0; index < fields.length; index++) {
      if (newValues[index] === oldValues[index]) continue;
      const field = fields[index], spelled = spellQuartoVisibleText(field, newValues[index]);
      if (spelled == null) return null;
      changes.push(captionChange(raw.slice(field.from, field.to), spelled, entry.start + field.from));
    }
    return changes;
  }
  const caption = quartoCaption(raw);
  const oldText = oldNode.childCount === 1 ? flatCaption(oldNode.firstChild) : null;
  const newText = newNode.childCount === 1 ? flatCaption(newNode.firstChild) : null;
  if (!caption || oldText !== caption.value || newText == null || newText === oldText) return null;
  const replacement = replaceQuartoCaption(raw, newText);
  const nextCaption = replacement == null ? null : quartoCaption(replacement);
  if (!nextCaption || nextCaption.value !== newText ||
      replacement.slice(0, caption.from) !== raw.slice(0, caption.from) ||
      replacement.slice(nextCaption.to) !== raw.slice(caption.to)) return null;
  return [minimalChange(raw, replacement, entry.start)];
}

function listExitPlan({ oldChanged, newChanged, source, format, map }) {
  if (oldChanged.length !== 1 || newChanged.length !== 2) return null;
  const oldList = oldChanged[0].node;
  const nextList = newChanged[0].node;
  const paragraph = newChanged[1].node;
  const oldLast = oldList.lastChild;
  if (!["ordered_list", "bullet_list"].includes(blockType(oldChanged[0])) ||
      blockType(newChanged[0]) !== blockType(oldChanged[0]) || blockType(newChanged[1]) !== "paragraph" ||
      oldList.childCount < 2 || nextList.childCount !== oldList.childCount - 1 || textOf(paragraph) == null ||
      oldLast?.childCount !== 1 || oldLast.firstChild?.type.name !== "paragraph" || oldLast.firstChild.content.size !== 0 ||
      Array.from({ length: nextList.childCount }, (_, index) => oldList.child(index).eq(nextList.child(index))).some(equal => !equal)) return null;
  return afterListPlan({ owner: mapBlockAt(map, oldChanged[0]), oldList, nextList, paragraph, source, format });
}
/** Write a list, as it was or without its empty last item, with a paragraph after it. */
function afterListPlan({ owner, oldList, nextList, paragraph, source, format }) {
  if (!owner || !Number.isInteger(owner.start) || !Number.isInteger(owner.end)) return null;
  const oldSource = source.slice(owner.start, owner.end);
  if (serializeOneBlock(oldList, format) !== oldSource) return null;
  const newline = nativeNewline(source);
  let projected, terminal;
  if (format === "markdown" || format === "quarto") {
    const list = serializeOneBlock(nextList, format), listText = list.slice(0, list.length - listTrail(list, true).length);
    const paragraphText = serializeOneBlock(paragraph, format).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "");
    terminal = listTrail(oldSource, true);
    projected = `${listText}${newline}${newline}${paragraphText}${terminal}`;
  } else {
    projected = serialize({
      type: "doc",
      attrs: { prefix: "", suffix: "", source: newline, original: null, format },
      content: [nextList, paragraph].map(asJSON),
    }, format);
    terminal = /(?:\r?\n)+$/.exec(oldSource)?.[0] || "";
    if (terminal && !projected.endsWith(terminal)) projected += terminal;
  }
  if (typeof projected !== "string" || !projected) return null;
  if (nextList === oldList) {
    // Only an insertion, right after the last item, so that the caret maps to the end of the text.
    const end = oldSource.length - terminal.length, at = owner.start + end;
    return projected.startsWith(oldSource.slice(0, end))
      ? [{ from: at, to: at, expected: "", insert: projected.slice(end, projected.length - terminal.length) }] : null;
  }
  const change = minimalChange(oldSource, projected, owner.start);
  return change.expected || change.insert ? [change] : null;
}
function sameNodeType(a, b) {
  const type = node => node?.type?.name || node?.type;
  return type(a) === type(b);
}
function crossedHiddenComment(change, spans) {
  return spans.find(span => {
    if (!Number.isInteger(span.from) || !Number.isInteger(span.to) || span.to < span.from) return true;
    if (change.from === change.to) return change.from > span.from && change.from < span.to;
    return change.from < span.to && change.to > span.from;
  });
}
function figureDeleteOwnsBareLineJoins(change, window, source, spans) {
  const owner = window.oldChanged.length === 1 ? window.oldChanged[0].node : null;
  if (change.insert !== "" || owner?.type?.name !== "figure" || !owner.attrs?.figureLayout ||
      source.slice(change.from, change.to) !== change.expected) return false;
  const projection = projectComments(source, "latex");
  const from = projection.toProjected(change.from), to = projection.toProjected(change.to);
  if (from == null || to == null || projection.text.slice(from, to).trimEnd() !== owner.attrs.raw.trimEnd()) return false;
  const crossed = spans.filter(span => change.from < span.to && change.to > span.from);
  return crossed.length > 0 && crossed.every(span => span.from >= change.from && span.to <= change.to &&
    /^[ \t]*%[ \t]*(?:\r?\n)$/.test(source.slice(span.from, span.to)));
}

/**
 * A \subfloat caption sits in a [...] argument, which a ] outside braces would end
 * early. Checked on the planned source, so it covers every plan. A figure replaced
 * through its source dialog has a new raw and is not a caption edit.
 */
function breaksSubfloatCaption(window, map, source, result) {
  const first = window.oldChanged[0], last = window.oldChanged.at(-1);
  const start = first && mapBlockAt(map, first)?.start, end = last && mapBlockAt(map, last)?.end;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  const oldSource = source.slice(start, end);
  if (!oldSource.includes("\\subfloat")) return false;
  const owners = blocks => {
    const found = [];
    const visit = node => {
      const raw = node.attrs.raw ?? node.attrs.value;
      if (typeof raw === "string" && raw.includes("\\subfloat")) {
        found.push({ raw, content: node.content, panels: node.type.name === "figure" && node.attrs.figureLayout === "subfloat" });
      }
      node.forEach(visit);
    };
    blocks.forEach(block => visit(block.node));
    return found;
  };
  const before = owners(window.oldChanged);
  if (!before.some(owner => owner.panels)) return false;
  const after = owners(window.newChanged);
  if (before.length !== after.length || before.some((owner, index) => owner.raw !== after[index].raw)) {
    // Panels cannot be paired once an owner is added, removed or replaced, so a
    // caption edit in the same batch waits.
    return after.some(owner => {
      const same = owner.panels ? before.filter(old => old.panels && old.raw === owner.raw) : [];
      return same.length > 0 && !same.some(old => old.content.eq(owner.content));
    });
  }
  const panels = text => JSON.stringify(subfloatPanels(projectComments(text, "latex").text));
  return panels(oldSource) !== panels(result.slice(start, result.length - (source.length - end)));
}

// Emptying a Quarto list-table cell joins the hidden padding on both sides of
// its text. More than the separator and three spaces, or a tab, would make
// `cellSpan` in quarto-list-table.js decline the table, so drop the excess.
// Only cells that held text before this batch and hold none now are trimmed,
// each as one change that takes in the batch's other changes to that cell.
function trimEmptiedListTableCells({ before, after, source, map, changes, transactions }) {
  const maps = transactions.flatMap(tr => tr.mapping.maps);
  const inverse = new Mapping(maps).invert();
  const seen = new Set();
  let result = changes;
  changedListTableCells(after.doc, maps, (cell, pos) => {
    if (seen.has(pos)) return;
    seen.add(pos);
    const $old = before.doc.resolve(inverse.map(pos + 2, -1));
    if (cell.firstChild.content.size || !$old.parent.isTextblock || !$old.parent.content.size ||
        $old.node(-1).type.name !== "table_cell") return;
    const from = mapSource(map, $old.start(), 1), to = mapSource(map, $old.end(), -1);
    if (from == null || to == null) return;
    const own = result.filter(change => change.from <= to && change.to >= from);
    const start = Math.min(from, ...own.map(change => change.from)), end = Math.max(to, ...own.map(change => change.to));
    const text = applySourceChanges(source.slice(start, end),
      own.map(change => ({ ...change, from: change.from - start, to: change.to - start })));
    if (text == null || /[^ \t]/.test(text)) return;
    const left = /[ \t]*$/.exec(source.slice(source.lastIndexOf("\n", start - 1) + 1, start))[0];
    const right = /^[ \t]*/.exec(source.slice(end))[0];
    const kept = /^ {0,4}/.exec(left + text + right)[0];
    if (kept === left + text + right) return;
    result = [...result.filter(change => !own.includes(change)),
      minimalChange(source.slice(start - left.length, end + right.length), kept, start - left.length)];
  });
  // The app refuses two changes that start at the same offset.
  if (seen.size && new Set(result.map(change => change.from)).size < result.length) {
    const next = applySourceChanges(source, result);
    if (next != null) return [minimalChange(source, next)];
  }
  return result;
}

/**
 * Plan one ProseMirror transaction batch as native source splices. `map` is
 * built from `before` and supplies source boundaries for its visible positions.
 * This first planner deliberately accepts only reversible text, mark, split,
 * and join operations with exact ownership; every other transaction declines.
 */
export function planTransaction({ before, after, source, format, map, transactions = [] }) {
  if (!before?.doc || !after?.doc || typeof source !== "string" || !map?.toSource || !map?.toVisual || !Array.isArray(map.blocks)) return fail("missing-snapshot-or-source-map");
  if (!new Set(["latex", "typst", "markdown", "quarto", "org"]).has(format)) return fail("unsupported-format");
  if (before.doc.eq(after.doc)) return { changes: [], source };
  if (transactions.some(tr => !tr || typeof tr.docChanged !== "boolean")) return fail("invalid-transaction-batch");
  const shown = removedAtomsAsText({ before, source, format, map, transactions });
  if (shown) ({ before, after, map, transactions } = shown);
  // An atom replaced by the same source.
  if (shown && before.doc.eq(after.doc)) return { changes: [], source };
  const window = commonWindow(before, after, transactions);
  // A moderncv description occupies a single braced argument.
  if (format === "latex" && window.newChanged.some(({ node }) => node.attrs?.environment === "cventry" &&
      (node.childCount !== 1 || node.firstChild.type.name !== "paragraph"))) return fail("cventry-description-structure-change");
  if (!window.oldChanged.length && !window.newChanged.length) return fail("unresolved-document-change");
  if (!window.oldChanged.every(block => mapBlockAt(map, block))) return fail("source-owner-not-in-snapshot");
  if (onlyBlankParagraphsDiffer({ before, after, window, map })) return { changes: [], source };
  let changes = sourceChangesForDiff({ before, after, source, format, map, window, transactions, cover: shown?.cover });
  if (changes?.reason) return changes;
  if (format === "markdown" || format === "quarto") changes = separatePadding(fitAlignedGrids(changes, transactions, source, map), transactions);
  if (!changes?.length) {
    const diffFrom = before.doc.content.findDiffStart(after.doc.content);
    const diffEnds = diffFrom == null ? null : before.doc.content.findDiffEnd(after.doc.content);
    if (diffFrom != null && diffEnds) {
      const nativeFrom = mapSource(map, diffFrom, -1);
      const nativeTo = mapSource(map, diffEnds.a, 1);
      const crossed = (map.spans || []).find(span => Number.isInteger(nativeFrom) && Number.isInteger(nativeTo) &&
        nativeFrom <= span.from && nativeTo >= span.to);
      if (crossed) return hiddenCommentFailure(crossed);
    }
    return fail("transaction-has-no-safe-native-mapping");
  }
  changes = padBlankParagraph({ changes, before, after, map, source, format });
  changes = escapeCompletedMarker({ before, after, source, format, map, window, changes });
  if (format === "typst") changes = escapeCommentStarts({ source, changes, map, window });
  if (format === "quarto") changes = trimEmptiedListTableCells({ before, after, source, map, changes, transactions });
  for (const change of changes) {
    const crossed = crossedHiddenComment(change, map.spans || []);
    if (crossed && !figureDeleteOwnsBareLineJoins(change, window, source, map.spans || [])) return hiddenCommentFailure(crossed);
  }
  // The host orders splices by their start alone.
  changes = joinChangesAtSameStart(changes);
  if (format === "latex") changes = guardLatexRows({ doc: before.doc, source, changes, map });
  const result = applySourceChanges(source, changes);
  if (result == null) return fail("source-guard-mismatch");
  if (format === "latex" && breaksSubfloatCaption(window, map, source, result)) return fail("subfloat-caption-bracket");
  return { changes, source: result };
}
