import { blankParagraphPadding } from "./blank-paragraphs.js";
import { escapeProse } from "./container-split.js";
import { serialize } from "./core.js";
import { latexHeadingCommandForLevel, parseTypstHeading } from "./headings.js";
import { blankEnd, blankStart, escapeNativeText, isBlankText, minimalChange, nativeNewline } from "./native.js";
import { typstListEnd } from "./typst-lists.js";
import { proseAtomSource } from "./prose-atoms.js";
import { Slice } from "prosemirror-model";

const nodeType = node => node?.type?.name || node?.type;
const fail = () => null;
const ownChildren = doc => {
  const result = [];
  doc.forEach((node, from) => result.push({ node, from, to: from + node.nodeSize }));
  return result;
};
const entryAt = (map, block) => map?.blocks?.find(item => item.from === block.from && item.to === block.to) || null;
const sourceAt = (map, pos, assoc = 1) => {
  const offset = map?.toSource?.(pos, assoc);
  return Number.isInteger(offset) ? offset : null;
};
const visualAt = (map, offset, assoc = 1) => {
  const pos = map?.toVisual?.(offset, assoc);
  return Number.isInteger(pos) ? pos : null;
};
const crossesComment = (from, to, spans) => spans.some(span => {
  if (!Number.isInteger(span.from) || !Number.isInteger(span.to) || span.to < span.from) return true;
  return from === to ? from > span.from && from < span.to : from < span.to && to > span.from;
});
const hasAtom = (doc, from, to) => {
  let atom = false;
  doc.nodesBetween(from, to, node => { if (node.isAtom && !node.isText && proseAtomSource(node) == null) atom = true; });
  return atom;
};
const simpleInlineText = node => {
  let text = "";
  let safe = true;
  node.descendants(child => {
    if (child.isText) {
      if (child.marks?.length) safe = false;
      text += child.text;
    } else if (proseAtomSource(child) != null && !child.marks.length) text += child.attrs.value;
    else if (child.isInline) safe = false;
  });
  return safe ? text : null;
};
const exactBlock = (block, map, source) => {
  const owner = entryAt(map, block);
  if (!owner || !Number.isInteger(owner.start) || !Number.isInteger(owner.end) || owner.start < 0 || owner.end < owner.start || owner.end > source.length) return null;
  const raw = owner.node.attrs?.raw;
  if (typeof raw !== "string" || source.slice(owner.start, owner.end) !== raw) return null;
  return { owner, raw };
};
const editableRange = (block, map, source) => {
  const owner = entryAt(map, block);
  if (!owner || !Number.isInteger(owner.start) || !Number.isInteger(owner.end)) return null;
  const type = nodeType(block.node);
  let from, to;
  if (type === "paragraph" || type === "heading") {
    from = sourceAt(map, block.from + 1, 1);
    to = sourceAt(map, block.to - 1, -1);
  } else if (block.node.isAtom || block.node.type?.spec?.atom || type === "raw_block") {
    const raw = (owner.node.attrs?.raw ?? owner.node.attrs?.value)?.trim();
    if (typeof raw !== "string") return null;
    from = source.indexOf(raw, owner.start);
    to = from < 0 ? null : from + raw.length;
    if (to > owner.end || source.slice(from, to) !== raw) return null;
  } else return null;
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from || from < owner.start || to > owner.end) return null;
  return { from, to, expected: source.slice(from, to), owner };
};
const oneSplice = (from, to, expected, insert, spans) => {
  if (crossesComment(from, to, spans)) return null;
  return [{ from, to, expected, insert }];
};

function tableDeleteObject(node) {
  if (node?.type?.name === "table") return true;
  if (node?.type?.name !== "container" || !["figure", "table", "table*", "threeparttable", "longtable"].includes(node.attrs?.environment)) return false;
  let count = 0;
  node.descendants(child => { if (child.type?.name === "table") count++; });
  return count === 1;
}
function sameEditableTree(a, b) {
  if (!a || !b || nodeType(a) !== nodeType(b) || a.childCount !== b.childCount || a.text !== b.text) return false;
  if (a.isLeaf) return a.eq(b);
  for (let i = 0; i < a.childCount; i++) if (!sameEditableTree(a.child(i), b.child(i))) return false;
  return true;
}

// Remove one selected object while keeping the surrounding native separators.
// This mirrors tools/pm/edits-lib.mjs's removedBlock behavior, but deliberately
// keeps the following block's indentation (only whole blank lines are consumed),
// and only accepts an exact node selection so a broader range cannot erase unowned source.
function objectDelete({ before, after, source, map, transactions }) {
  if (transactions.length !== 1) return fail();
  const tr = transactions[0];
  const step = tr.steps?.length === 1 ? tr.steps[0] : null;
  if (!step || step.from == null || step.to <= step.from || step.slice?.content?.size || tr.docChanged !== true) return fail();

  const node = before.doc.nodeAt(step.from);
  const type = nodeType(node);
  const footnoteDefinition = type === "paragraph" && ["markdown", "quarto"].includes(node?.attrs?.format) && /^\[\^[^\]\r\n]+\]:/.test(node?.attrs?.leading || "");
  const tableObject = tableDeleteObject(node);
  const object = node?.isAtom || node?.type?.spec?.atom || node?.isLeaf || type === "figure" || type === "raw_block" || type === "math_display" || tableObject || footnoteDefinition;
  if (!node || step.from + node.nodeSize !== step.to || !object || type === "text" || type === "paragraph" && !footnoteDefinition || type === "heading") return fail();
  const found = { node, pos: step.from };

  // Confirm the transaction removed only that node and left the rest intact.
  const expectedAfter = before.doc.replace(step.from, step.to, Slice.empty);
  if (!expectedAfter.eq(after.doc)) return fail();

  if (node.isBlock) {
    const resolved = before.doc.resolve(step.from);
    // A nested object has no top-level `map.blocks` owner. Use the exact
    // mapped node range, then widen only across its own indented line. This
    // keeps the next line's indentation and leaves top-level deletion's
    // separator policy below unchanged.
    if (resolved.depth > 0) {
      const from = sourceAt(map, step.from, -1);
      const to = sourceAt(map, step.to, 1);
      const raw = node.attrs?.raw ?? node.attrs?.value;
      if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from ||
          typeof raw !== "string" || source.slice(from, to) !== raw) return fail();
      // A nested raw block may own the newline after its container title.
      // Keep that separator and remove the complete indented body line(s).
      if (type === "raw_block" && /^\r?\n[ \t]*\S/.test(raw) && raw.endsWith("\n")) {
        const start = from + raw.indexOf("\n") + 1;
        return oneSplice(start, to, source.slice(start, to), "", map.spans || []);
      }
      const lineStart = source.lastIndexOf("\n", from - 1) + 1;
      const indentation = source.slice(lineStart, from);
      if (!/^[ \t]*$/.test(indentation)) return fail();
      const endsAtLineStart = to > 0 && source[to - 1] === "\n";
      const lineEnd = endsAtLineStart ? -1 : source.indexOf("\n", to);
      const trailing = source.slice(to, lineEnd < 0 ? (endsAtLineStart ? to : source.length) : lineEnd);
      if (!/^[ \t\r]*$/.test(trailing)) return fail();
      const spliceTo = endsAtLineStart ? to : lineEnd < 0 ? source.length : lineEnd + 1;
      return oneSplice(lineStart, spliceTo, source.slice(lineStart, spliceTo), "", map.spans || []);
    }
    const block = { from: found.pos, to: found.pos + node.nodeSize };
    const owner = entryAt(map, block);
    if (!owner || nodeType(owner.node) !== type || !Number.isInteger(owner.start) || !Number.isInteger(owner.end)) return fail();
    if (tableObject && !sameEditableTree(owner.node, node)) return fail();
    const rawValue = owner.node.attrs?.raw ?? owner.node.attrs?.value;
    const nodeValue = node.attrs?.raw ?? node.attrs?.value;
    const raw = footnoteDefinition ? rawValue : rawValue?.trim();
    const nodeRaw = footnoteDefinition ? nodeValue : nodeValue?.trim();
    if (typeof raw !== "string" || !raw || !tableObject && raw !== nodeRaw) return fail();
    const from = source.indexOf(raw, owner.start);
    const to = from < 0 ? null : from + raw.length;
    if (to == null || from < owner.start || to > owner.end || source.slice(from, to) !== raw) return fail();

    const beforeText = source.slice(0, from), afterText = source.slice(to);
    const left = beforeText.trimEnd(), right = afterText.trimStart();
    const leftGap = beforeText.slice(left.length);
    const rightGap = afterText.slice(0, afterText.length - right.length);
    const parent = before.doc.resolve(step.from);
    const index = parent.index();
    const keepsParagraphs = index > 0 && index + 1 < parent.parent.childCount &&
      parent.parent.child(index - 1).type.name === "paragraph" && parent.parent.child(index + 1).type.name === "paragraph";
    const blank = keepsParagraphs || [leftGap, rightGap].some(gap => /\n[ \t]*\r?\n/.test(gap));
    const spliceFrom = left.length;
    // Keep the indentation of the next line (after its last newline) so an
    // indented code block or nested list item that follows keeps its shape.
    const keptIndent = right && rightGap.includes("\n") ? rightGap.match(/[ \t]*$/)[0] : "";
    const spliceTo = source.length - right.length - keptIndent.length;
    const insert = !left ? "" : nativeNewline(source).repeat(right && blank ? 2 : 1);
    return oneSplice(spliceFrom, spliceTo, source.slice(spliceFrom, spliceTo), insert, map.spans || []);
  }

  const from = sourceAt(map, found.pos, -1);
  const to = sourceAt(map, found.pos + node.nodeSize, 1);
  if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from) return fail();
  const raw = node.attrs?.raw ?? (type === "raw_inline" ? node.attrs.value : type === "math_inline" ? `$${node.attrs.value}$` : null);
  if (typeof raw !== "string" || source.slice(from, to) !== raw) return fail();
  return oneSplice(from, to, raw, "", map.spans || []);
}

function vimDelete({ before, after, source, map, transactions }) {
  if (transactions.length !== 1 || transactions[0].getMeta?.("visualVim") !== "dd") return fail();
  const tr = transactions[0];
  const step = tr.steps?.length === 1 ? tr.steps[0] : null;
  if (!step || step.from == null || step.to <= step.from || tr.docChanged !== true) return fail();
  const oldBlocks = ownChildren(before.doc);
  const selected = oldBlocks.filter(block => block.from >= step.from && block.to <= step.to);
  if (selected.length !== 1 || selected[0].from !== step.from || selected[0].to !== step.to) return fail();
  const old = selected[0];
  if (nodeType(old.node) !== "paragraph" && !(old.node.isAtom || old.node.type?.spec?.atom || nodeType(old.node) === "raw_block")) return fail();
  const next = ownChildren(after.doc);
  const selectedIndex = oldBlocks.indexOf(old);
  if (next.length !== oldBlocks.length - 1 || next.some((block, index) => {
    const oldIndex = index < selectedIndex ? index : index + 1;
    return !block.node.eq(before.doc.child(oldIndex));
  })) return fail();
  const range = editableRange(old, map, source);
  if (!range) return fail();
  let {from, to} = range;
  if (old.node.type.name === "paragraph") {
    const next = oldBlocks[selectedIndex + 1], prev = oldBlocks[selectedIndex - 1];
    if (next) {
      const start = entryAt(map, next)?.start;
      if (start == null) return null;
      const nextAt = start + (source.slice(start).match(/^\s*/)?.[0].length || 0);
      if (!source.slice(to, nextAt).trim()) to = nextAt;
    } else if (prev) {
      const end = entryAt(map, prev)?.end;
      if (end == null) return null;
      const prevAt = source.slice(0, end).trimEnd().length;
      if (!source.slice(prevAt, from).trim()) from = prevAt;
    }
  }
  return oneSplice(from, to, source.slice(from, to), "", map.spans || []);
}

function vimPaste({ before, after, source, map, transactions }) {
  if (transactions.length !== 1 || transactions[0].getMeta?.("visualVim") !== "p") return fail();
  const tr = transactions[0];
  const step = tr.steps?.length === 1 ? tr.steps[0] : null;
  const inserted = step?.slice?.content?.childCount === 1 ? step.slice.content.child(0) : null;
  if (!step || !inserted || step.from !== step.to || tr.docChanged !== true) return fail();
  const oldBlocks = ownChildren(before.doc), newBlocks = ownChildren(after.doc);
  if (newBlocks.length !== oldBlocks.length + 1) return fail();
  let targetIndex = oldBlocks.findIndex(block => block.to === step.from);
  if (targetIndex < 0 || newBlocks.some((block, i) => {
    if (i === targetIndex + 1) return !block.node.eq(inserted);
    const oldIndex = i <= targetIndex ? i : i - 1;
    return !block.node.eq(oldBlocks[oldIndex].node);
  })) return fail();
  const target = entryAt(map, oldBlocks[targetIndex]);
  if (target?.end == null || target.start == null) return null;
  const { format } = before.doc.attrs, newline = nativeNewline(source);
  const payload = serialize({type:"doc", content:[inserted.toJSON()]}, format).trim();
  if (!payload) return null;
  const blank = blankParagraphPadding(map, oldBlocks[targetIndex].from + 1, source, format);
  if (blank) return oneSplice(blank.offset, blank.offset, "", blank.before + payload + blank.after, map.spans || []);
  const at = target.end - blankEnd(source.slice(target.start, target.end)).length, rest = source.slice(at);
  // A blank line before the next block, or a line ending before the end of the environment.
  const followed = oldBlocks.slice(targetIndex + 1).some(({ node }) => node.isAtom || node.content.size);
  const needed = followed ? 2 : Number(!isBlankText(rest));
  const missing = Math.max(0, needed - (blankStart(rest).split("\n").length - 1));
  return oneSplice(at, at, "", newline.repeat(2) + payload + newline.repeat(missing), map.spans || []);
}

function paragraphHeading({ before, after, source, format, map, window }) {
  if (window.oldChanged.length !== 1 || window.newChanged.length !== 1) return fail();
  const old = window.oldChanged[0], next = window.newChanged[0];
  const fromType = nodeType(old.node), toType = nodeType(next.node);
  if (!(["paragraph", "heading"].includes(fromType) && ["paragraph", "heading"].includes(toType)) || fromType === toType) return fail();
  const exact = exactBlock(old, map, source);
  if (!exact || simpleInlineText(old.node) == null || simpleInlineText(next.node) == null ||
      simpleInlineText(old.node) !== simpleInlineText(next.node)) return fail();
  if (hasAtom(before.doc, old.from, old.to) || hasAtom(after.doc, next.from, next.to)) return fail();
  let insert;
  if (fromType === "paragraph") {
    const content = source.slice(exact.owner.start, exact.owner.end);
    if (format === "latex") {
      const leading = content.match(/^\s*/)?.[0] || "";
      const trailing = content.match(/\s*$/)?.[0] || "";
      const body = content.slice(leading.length, content.length - trailing.length);
      if (!body || /(?:^|[^\\])[%]/.test(body)) return fail();
      const command = latexHeadingCommandForLevel(next.node.attrs.level || 1, before.doc.attrs.latexBookLike);
      insert = `${leading}\\${command}{${body}}${trailing}`;
    } else {
      const prefixLength = content.match(/^\s*/)?.[0].length || 0;
      const suffixLength = content.match(/\s*$/)?.[0].length || 0;
      const body = content.slice(prefixLength, content.length - suffixLength);
      if (!body) return fail();
      const marker = format === "typst" ? `${"=".repeat(Math.max(1, Math.min(6, next.node.attrs.level || 1)))} ` : `${"#".repeat(Math.max(1, Math.min(6, next.node.attrs.level || 1)))} `;
      insert = content.slice(0, prefixLength) + marker + body + content.slice(content.length - suffixLength);
    }
  } else {
    const raw = exact.raw;
    let match;
    // A Typst label would stay behind as visible prose once the heading marker goes.
    if (format === "typst" && parseTypstHeading(raw)?.label) return fail();
    if (format === "latex") {
      match = /^(\s*)(\\(?:chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?)(?:\s*(?:\[[^\]]*\])?\s*)\{([\s\S]*)\}(?:\s*\\label\{[^{}]+\})?(\s*)$/.exec(raw);
      if (!match || /\\label|\[[^\]]*\]/.test(raw)) return fail();
      insert = match[1] + match[3] + match[4];
    } else {
      match = /^(\s*)(?:={1,6}|#{1,6})[ \t]+([^\r\n]*?)(\s*)$/.exec(raw);
      if (!match) return fail();
      insert = match[1] + match[2] + match[3];
    }
  }
  return oneSplice(exact.owner.start, exact.owner.end, exact.raw, insert, map.spans || []);
}

function crossParagraphReplacement({ before, after, source, format, map, transactions }) {
  if (transactions.length !== 1) return fail();
  const tr = transactions[0];
  const step = tr.steps?.length === 1 ? tr.steps[0] : null;
  if (!step || step.from >= step.to || !step.slice?.content?.childCount) return fail();
  let insertedText = "";
  let insertionSafe = true;
  if (step.slice.content.childCount === 1 && nodeType(step.slice.content.firstChild) === "paragraph") {
    insertedText = simpleInlineText(step.slice.content.firstChild);
    insertionSafe = insertedText != null;
  } else {
    step.slice.content.forEach(node => {
      if (node.isText && !node.marks?.length) insertedText += node.text;
      else insertionSafe = false;
    });
  }
  if (!insertionSafe) return fail();
  const affected = ownChildren(before.doc).filter(block => block.to > step.from && block.from < step.to);
  if (!affected.length || affected.some(block => nodeType(block.node) !== "paragraph" || !entryAt(map, block))) return fail();
  const firstRange = editableRange(affected[0], map, source);
  const lastRange = editableRange(affected.at(-1), map, source);
  if (!firstRange || !lastRange) return fail();
  let from, to;
  const wholeBlocks = step.from <= affected[0].from && step.to >= affected.at(-1).to;
  if (wholeBlocks) {
    from = firstRange.from;
    to = lastRange.to;
  } else {
    from = sourceAt(map, step.from, 1);
    to = sourceAt(map, step.to, -1);
    if (from == null || to == null || visualAt(map, from, 1) !== step.from || visualAt(map, to, -1) !== step.to) return fail();
  }
  if (to <= from || hasAtom(before.doc, step.from, step.to) || crossesComment(from, to, map.spans || [])) return fail();
  const expected = source.slice(from, to);
  const visualOld = before.doc.textBetween(step.from, step.to, "\n", "\ufffc");
  const normalized = expected.replace(/\r?\n[ \t]*\r?\n/g, "\n");
  if (normalized !== visualOld) return fail();
  const insert = escapeNativeText(insertedText, format, source.slice(0, from));
  const nextDoc = after.doc;
  if (!nextDoc || !nextDoc.textContent.includes(insertedText)) return fail();
  return [{ from, to, expected, insert }];
}

const isTypstList = node => Boolean(node?.attrs.environment?.startsWith("typst-list-"));
const writeTypst = node => serialize({ type: "doc", attrs: { prefix: "", suffix: "", source: null, original: null, format: "typst" }, content: [node.toJSON()] }, "typst");
/** A paragraph that the source does not hold yet, with its typed text escaped. */
const newProse = node => node.type.create(node.attrs, escapeProse(node.content.content, "typst", true));

/** The paragraphs typed or pasted after leaving a Typst list, separated from it by a blank line. */
function paragraphsAfterTypstList({ source, format, map, transactions, previous, window }) {
  if (format !== "typst" || window.oldChanged.length || !window.newChanged.length || window.newChanged.some(({ node }) => nodeType(node) !== "paragraph") ||
      !isTypstList(previous?.node) || !transactions.some(tr => tr.getMeta?.("pendingParagraph"))) return fail();
  const owner = entryAt(map, previous);
  if (!owner || !Number.isInteger(owner.start) || !Number.isInteger(owner.end)) return fail();
  const newline = nativeNewline(source);
  const content = window.newChanged.map(({ node }) => writeTypst(newProse(node)).trim()).filter(Boolean).join(newline.repeat(2));
  if (!content) return fail();
  const at = owner.start + typstListEnd(source.slice(owner.start, owner.end));
  const rest = source.slice(at);
  const closing = rest.trim() && !/^[ \t]*\r?\n[ \t]*\r?\n/.test(rest) ? newline : "";
  return oneSplice(at, at, "", newline.repeat(2) + content + closing, map.spans || []);
}

/** Rows added to, split in or removed from one Typst list. */
function typstListRows({ source, format, map, window }) {
  const old = window.oldChanged[0]?.node, next = window.newChanged[0]?.node;
  if (format !== "typst" || window.oldChanged.length !== 1 || window.newChanged.length !== 1 || !isTypstList(old) ||
      old.attrs.environment !== next.attrs.environment || old.childCount === next.childCount) return fail();
  const owner = entryAt(map, window.oldChanged[0]);
  if (!owner || !Number.isInteger(owner.start) || !Number.isInteger(owner.end)) return fail();
  // Text typed before or after the list can leave the live list with other blank lines around it than the source.
  const lead = value => /^(?:[ \t]*\r?\n)*/.exec(value)[0].length, body = value => value.slice(lead(value), typstListEnd(value));
  const native = body(writeTypst(old)), own = source.slice(owner.start, owner.end);
  if (body(own) !== native) return fail();
  const rows = next.content.content.map(row => nodeType(row) === "paragraph" && row.attrs.raw == null ? newProse(row) : row);
  const change = minimalChange(native, body(writeTypst(next.type.create(next.attrs, rows))), owner.start + lead(own));
  return change.expected || change.insert ? oneSplice(change.from, change.to, change.expected, change.insert, map.spans || []) : fail();
}

/** Return guarded source splices for supported structural ProseMirror edits. */
export function structuralChanges({ before, after, source, format, map, transactions = [] }) {
  if (!before?.doc || !after?.doc || typeof source !== "string" || !map?.toSource || !Array.isArray(map.blocks)) return null;
  if (transactions.some(transaction => !transaction || typeof transaction.docChanged !== "boolean")) return null;
  if (transactions.length === 1) {
    const vim = transactions[0].getMeta?.("visualVim");
    if (vim === "dd") return vimDelete({ before, after, source, map, transactions });
    if (vim === "p") return vimPaste({ before, after, source, map, transactions });
    const deletion = objectDelete({ before, after, source, map, transactions });
    if (deletion) return deletion;
  }
  const oldBlocks = ownChildren(before.doc), newBlocks = ownChildren(after.doc);
  let prefix = 0;
  while (prefix < oldBlocks.length && prefix < newBlocks.length && oldBlocks[prefix].node.eq(newBlocks[prefix].node)) prefix++;
  let suffix = 0;
  while (suffix < oldBlocks.length - prefix && suffix < newBlocks.length - prefix &&
    oldBlocks[oldBlocks.length - 1 - suffix].node.eq(newBlocks[newBlocks.length - 1 - suffix].node)) suffix++;
  const window = {
    oldChanged: oldBlocks.slice(prefix, oldBlocks.length - suffix),
    newChanged: newBlocks.slice(prefix, newBlocks.length - suffix),
  };
  const afterList = paragraphsAfterTypstList({ source, format, map, transactions, previous: oldBlocks[prefix - 1], window });
  if (afterList) return afterList;
  const rows = typstListRows({ source, format, map, window });
  if (rows) return rows;
  const conversion = paragraphHeading({ before, after, source, format, map, window });
  if (conversion) return conversion;
  return crossParagraphReplacement({ before, after, source, format, map, transactions });
}
