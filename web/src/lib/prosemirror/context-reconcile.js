import { latexAuthorNoteOverrides } from "./latex-author-notes.js";
import { changesTypstRotatedLabel } from "./typst-rotate-cells.js";
import { isTypstEmptyBoxAtom } from "./typst-content-calls.js";
import { changesTypstScript } from "./typst-script-escapes.js";
import { commandTakesNext } from "./command-follower.js";
import { followsControlWordAtom } from "./latex-control-word.js";
import { opensWithStar, startsTexLine } from "./latex-row-guard.js";
import { visibleInlineText } from "./escaped-text.js";
import { escapeNativeText, escapeParagraphStart, isBlankText } from "../prosemirror-shared/native.js";
import { missingOuterPipes } from "./tables.js";
import { markdownEntityAt } from "../prosemirror-shared/markdown-inline-source.js";
import { touchesExample } from "./markdown-example-lists.js";
import { touchesMetadataBlock } from "./markdown-metadata-block.js";
import { touchesRawLatex } from "./markdown-raw-latex.js";
import { leavesShortcodeLink } from "./quarto-shortcodes.js";
import { changesMarkdownReferences } from "./markdown-references.js";
import { emptyDivDepth, holdsNothing } from "./empty-div.js";
import { showsDocumentName } from "./quarto-metadata-nested.js";
import { touchesVideo } from "./quarto-plain-div.js";
import { isAnyTypstList } from "./typst-lists.js";
const children = doc => {
  const out = [];
  doc?.forEach?.(node => out.push(node));
  return out;
};
const hasResumedLatexEnumeration = doc => {
  let found = false;
  doc?.descendants?.(node => {
    if (node.type.name === "ordered_list" && node.attrs.format === "latex" &&
        (node.attrs.listOptions || "").split(",").some(option => /^(?:resume|resume\*)$/.test(option.trim()))) found = true;
  });
  return found;
};

/** Structural list edits affect only the derived starts of resumed enumerates. */
export function transactionChangesLatexListStructure(transactions, format) {
  if (format !== "latex") return false;
  for (const transaction of transactions || []) {
    for (const [index, step] of transaction.steps.entries()) {
      const pos = Number.isInteger(step.from) ? step.from : step.pos;
      if (!Number.isInteger(pos)) continue;
      const doc = transaction.docs[index];
      const old = doc.nodeAt(pos);
      const needsResumeUpdate = () => hasResumedLatexEnumeration(doc) || hasResumedLatexEnumeration(transaction.doc);
      if (old?.type.name === "ordered_list" && old.attrs.format === "latex") {
        const mappedStart = transaction.mapping.slice(index).map(pos, 1);
        const updated = transaction.doc.nodeAt(mappedStart);
        if ((updated?.type.name !== "ordered_list" || updated.childCount !== old.childCount ||
            updated.attrs.displayStart !== old.attrs.displayStart || updated.attrs.listOptions !== old.attrs.listOptions) && needsResumeUpdate()) return true;
      }
      let insertedList = false;
      step.slice?.content?.forEach?.(node => {
        if (node.type.name === "ordered_list" && node.attrs.format === "latex") insertedList = true;
      });
      if (insertedList && needsResumeUpdate()) return true;

      const resolved = doc.resolve(Math.min(pos, doc.content.size));
      for (let depth = resolved.depth; depth > 0; depth--) {
        const list = resolved.node(depth);
        if (list.type.name !== "ordered_list" || list.attrs.format !== "latex") continue;
        const listStart = resolved.before(depth);
        const mappedStart = transaction.mapping.slice(index).map(listStart, 1);
        const updated = transaction.doc.nodeAt(mappedStart);
        if (updated?.type.name === "ordered_list" && updated.childCount !== list.childCount && needsResumeUpdate()) return true;
        break;
      }
    }
  }
  return false;
}

/** Whether two documents show the same text at the same positions. */
export const sameTextLayout = (a, b) => a.content.size === b.content.size &&
  a.textBetween(0, a.content.size, "\n", "\ufffc") === b.textBetween(0, b.content.size, "\n", "\ufffc");

// Splitting or joining items changes the markers the live list must own.
function changesLatexItems(doc, step) {
  if (step.jsonID !== "replace" || !step.slice) return false;
  const ends = [doc.resolve(step.from), doc.resolve(step.to)];
  const inList = ends.some($pos => Array.from({ length: $pos.depth + 1 }, (_, depth) => $pos.node(depth).type.name)
    .some(name => ["list_item", "ordered_list", "bullet_list"].includes(name)));
  return inList && (!ends[0].sameParent(ends[1]) || Boolean(step.slice.content.firstChild?.isBlock));
}

/**
 * An edit at the start of a LaTeX item that leaves `[` first may add a hidden
 * `{}` to the item's marker, so the live list needs the new source wrapper.
 */
function leavesBracketFirstInItem(doc, from, to) {
  let found = false;
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (node.type.name === "paragraph" && parent?.type.name === "list_item" &&
        from <= pos + 1 + /^\s*/.exec(node.textContent)[0].length && /^\s*\[/.test(node.textContent)) found = true;
    return !found;
  });
  return found;
}

/** A `*` or `[` left first in a table row or after a line break may add a hidden `{}`, which the live cell or break must own. */
const leavesStarFirst = $pos => startsTexLine($pos) &&
  opensWithStar($pos.parent.textBetween($pos.parentOffset, $pos.parent.content.size, "", "\ufffc"));

const declaration = (node, format) => {
  if (format === "latex") {
    let found = false;
    const inspect = child => {
      if (!["raw_inline", "raw_block"].includes(child?.type?.name)) return;
      const raw = String(child.attrs?.value || "");
      if (/^\s*\\NewDocumentCommand\b/.test(raw) || latexAuthorNoteOverrides(raw).size) found = true;
    };
    inspect(node);
    node?.descendants?.(inspect);
    if (found) return true;
  }
  if (node?.type?.name === "paragraph") return /^\s*\[\^[^\]]+\]:/.test(node.attrs.leading || "");
  if (node?.type?.name !== "raw_block") return false;
  const raw = String(node.attrs?.value || "");
  if (format === "typst") return /^\s*#(?:let|import)\b/.test(raw);
  if (format === "latex") return /^\s*\\(?:newcommand|newenvironment|renewenvironment|provideenvironment|NewDocumentEnvironment|newtheorem|newtcbtheorem)\b/.test(raw);
  if (format === "markdown" || format === "quarto") return /^ {0,3}\[[^\]\r\n]+\]:[ \t]*\S/.test(raw);
  return false;
};

// An entity completing or changing changes the parser's visible text length.
// Inspect only the edited textblock and the small syntax window around the
// replacement, rather than scanning every paragraph on each keystroke.
function touchesMarkdownEntity(doc, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
  const $from = doc.resolve(Math.max(0, Math.min(from, doc.content.size)));
  const $to = doc.resolve(Math.max(0, Math.min(to, doc.content.size)));
  if (!$from.parent.isTextblock || $from.parent !== $to.parent) return false;
  const parent = $from.parent;
  const changedFrom = $from.parentOffset, changedTo = $to.parentOffset;
  const scanFrom = Math.max(0, Math.min(changedFrom, changedTo) - 16);
  const scanTo = Math.min(parent.content.size, Math.max(changedFrom, changedTo) + 16);
  const local = parent.textBetween(scanFrom, scanTo, "", "\ufffc");
  const localFrom = changedFrom - scanFrom, localTo = changedTo - scanFrom;
  for (let at = Math.max(0, localFrom - 16); at <= Math.min(local.length - 1, localTo + 16); at++) {
    if (local[at] !== "&") continue;
    const entity = markdownEntityAt(local, at);
    if (entity && at <= localTo && at + entity.raw.length >= localFrom) return true;
  }
  return false;
}

/**
 * The parser shows style markers on both sides of an atom as text, as in `**a[^1]**`. Without the atom they can
 * read as one style.
 */
function joinsStyleMarkers(doc, from, to) {
  const $from = doc.resolve(from), $to = doc.resolve(to), { parent } = $from;
  if (!parent.isTextblock || parent !== $to.parent) return false;
  let atom = false;
  doc.nodesBetween(from, to, node => { if (node.isInline && node.isAtom && !node.isText) atom = true; });
  const marked = (start, end) => /[*_~^=]/.test(parent.textBetween(start, end, "", "\ufffc"));
  return atom && marked(0, $from.parentOffset) && marked($to.parentOffset, parent.content.size);
}

/** Clearing the first or last cell of a row without outer pipes adds one, which the live row must own. */
function addsOuterPipe(doc, pos) {
  const $pos = doc.resolve(Math.min(pos, doc.content.size));
  if ($pos.depth < 4 || $pos.parent.content.size || $pos.node(-3).type.name !== "table" || !$pos.node(-3).attrs.separator) return false;
  const row = $pos.node(-2), column = $pos.index(-2), missing = missingOuterPipes(row.attrs.raw);
  return missing.left && column === 0 || missing.right && column === row.childCount - 1;
}

/** A style around an inline atom may parse as one opaque atom; plain text keeps its positions. */
const restylesInlineAtom = (step, doc) => {
  if (step.jsonID !== "addMark" && step.jsonID !== "removeMark") return false;
  let atom = false;
  doc.nodesBetween(step.from, step.to, node => { if (node.isInline && node.isAtom && !node.isText) atom = true; });
  return atom;
};

/**
 * Only \textbf, \emph and \textit on one line stay editable around an escape. Over several lines they show it as
 * source, and any other wrapper (\underline, \texttt, \textcolor, \href, {\bf ...}) becomes one atom, unlike the live text.
 */
const keepsEscapes = mark => /^(?:\\(?:textbf|emph|textit)[ \t]*\{)?$/.test(mark.attrs.sourceOpen || "");
function locksLatexEscape(doc, from, to) {
  if (!(to > from)) return false;
  let found = false;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.marks.length || node.marks.every(keepsEscapes) && !/[\r\n]/.test(node.text)) return;
    const changed = node.text.slice(Math.max(0, from - pos), to - pos);
    if (escapeNativeText(changed, "latex") !== changed) found = true;
  });
  return found;
}

/** New, joined or replaced rows change the markers and source ranges of a Typst list. */
function typstListRowsChanged(transaction, index, doc, pos, step, old) {
  const resolved = doc.resolve(pos);
  for (let depth = resolved.depth; depth > 0; depth--) {
    const list = resolved.node(depth);
    if (!list.attrs.environment?.startsWith?.("typst-list-")) continue;
    if (old?.type.name === "figure" && step.to === pos + old.nodeSize) return true;
    const start = transaction.mapping.slice(index).map(resolved.before(depth), 1);
    return transaction.doc.nodeAt(start)?.childCount !== list.childCount;
  }
  return false;
}

const isTypstList = node => Boolean(node?.attrs.environment?.startsWith?.("typst-list-"));
/**
 * Text typed in a Typst list that is saved with an escape. A later row change is planned against the source
 * that the live list spells, so the live list must show the escape too.
 */
function escapesInTypstList(step, doc) {
  if (step.jsonID !== "replace" || !step.slice) return false;
  const $at = doc.resolve(step.from), { parent, depth } = $at;
  if (!parent.inlineContent || !Array.from({ length: depth }, (_, at) => $at.node(at)).some(isTypstList)) return false;
  if (step.slice.content.content.some(node => node.isText && escapeNativeText(node.text, "typst") !== node.text)) return true;
  // Also a marker that the edit completed at the start of a row, and a space there, which the parser gives to the row's own marker.
  const first = parent.firstChild;
  return isTypstList($at.node(-1)) && Boolean(first?.isText) && (/^[ \t]/.test(first.text) || escapeParagraphStart(first.text, "typst") !== first.text);
}

/** Whether a position has the same visible text around it in both documents, so a caret can stay there. */
export function samePlace(before, after, pos, format) {
  if (before.content.size !== after.content.size || pos < 0 || pos > after.content.size) return false;
  const a = before.resolve(pos), b = after.resolve(pos);
  return a.depth === b.depth && a.parentOffset === b.parentOffset && a.parent.type.name === b.parent.type.name &&
    a.end() === b.end() && visibleInlineText(before, a.start(), a.end(), format) === visibleInlineText(after, b.start(), b.end(), format);
}

const textblocks = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.isTextblock) found.push({ node, start: pos + 1 }); });
  return found;
};
/** Where a caret stays when the parsed document shows the same text there, or null when it has to be mapped. */
export function keptPlace(before, after, pos, format) {
  if (samePlace(before, after, pos, format)) return pos;
  if (format === "typst" && before.content.size !== after.content.size) {
    // Two lists that read back as one keep their rows in order, at another depth.
    const rows = textblocks(before), next = textblocks(after), index = rows.findIndex(({ node, start }) => start <= pos && pos <= start + node.content.size);
    if (index >= 0 && rows.length === next.length && rows.every(({ node }, at) => node.content.size === next[at].node.content.size &&
        node.textContent === next[at].node.textContent)) return next[index].start + pos - rows[index].start;
  }
  // The parser gives the spaces at the start of a Typst list row to the row's marker.
  const $pos = before.resolve(pos);
  if (format !== "typst" || $pos.depth < 2 || !$pos.parent.inlineContent || !isTypstList($pos.node(-1))) return null;
  const start = $pos.start(), first = $pos.parent.firstChild;
  const blanks = first?.isText ? /^[ \t]*/.exec(first.text)[0].length : 0;
  if (!blanks || before.content.size - after.content.size !== blanks || start > after.content.size) return null;
  const $start = after.resolve(start);
  return $start.depth === $pos.depth && $start.parent.type === $pos.parent.type && $start.parentOffset === 0 &&
    visibleInlineText(before, start + blanks, $pos.end(), format) === visibleInlineText(after, start, $start.end(), format)
    ? start + Math.max(0, $pos.parentOffset - blanks) : null;
}

/**
 * Whether the edit fills a list that had no source, an empty div, or the paragraph that waits after a list.
 * The live node then needs the new source, such as the line ending it gets. Positions stay.
 */
export function fillsBlankList(transactions) {
  return (transactions || []).some(transaction => transaction.steps.some((step, index) => {
    if (!step.slice?.size || !Number.isInteger(step.from)) return false;
    const pending = transaction.getMeta?.("pendingParagraph");
    const $from = transaction.docs[index].resolve(step.from), list = $from.depth ? $from.node(1) : null;
    if (emptyDivDepth($from)) return true;
    if (pending?.action === "create" && !pending.before && ["bullet_list", "ordered_list"].includes($from.nodeBefore?.type.name)) return true;
    // One item with one empty paragraph.
    return ["bullet_list", "ordered_list"].includes(list?.type.name) && list.content.size === 4 && isBlankText(list.attrs.raw ?? "");
  }));
}

/** Check only transaction-touched nodes, avoiding a document walk per keystroke. */
export function transactionChangesContextDefinition(transactions, format) {
  if (transactionChangesLatexListStructure(transactions, format) || fillsBlankList(transactions)) return true;
  if (format === "quarto" && transactions?.length && showsDocumentName(transactions.at(-1).doc)) return true;
  for (const transaction of transactions || []) {
    // Pasted text can read back as symbols, links or other inline objects.
    if (transaction.getMeta?.("paste") && transaction.steps.length) return true;
    // The atom's remaining source may parse as several nodes.
    if (transaction.getMeta?.("styleUnwrapped")) return true;
    for (const [index, step] of transaction.steps.entries()) {
      // Dropped text in several styles can be saved plain, as pasted text can.
      if (step.slice?.content.childCount > 1 && step.slice.content.firstChild.isInline) return true;
      const pos = Number.isInteger(step.from) ? step.from : step.pos;
      if (!Number.isInteger(pos)) continue;
      const doc = transaction.docs[index];
      const old = doc.nodeAt(pos);
      // Removing a paragraph's last inline atom leaves only its native blank
      // lines, which a preceding source block owns after parsing. Reconcile
      // that ownership before subsequent edits and history transactions.
      if (step.slice && !step.slice.size && step.to > pos) {
        const $from = doc.resolve(pos);
        // Clearing the first declaration group can expose a leading newline
        // that the next parse hides, shifting the following text.
        if (format === "latex" && $from.parentOffset === 0 && $from.parent.isTextblock &&
            old?.marks.some(mark => mark.type.name === "latex_declaration_group") &&
            (step.to === $from.end() || /^\r?\n/.test(doc.nodeAt(step.to)?.text || ""))) return true;
        if ($from.parent.isTextblock && $from.parentOffset === 0 &&
            step.to - pos === $from.parent.content.size &&
            $from.parent.content.content.some(node => node.isInline && node.isAtom && !node.isText) &&
            $from.depth === 1 && doc.maybeChild($from.index(0) - 1)?.type.name === "raw_block") return true;
      }
      // Each test reads only the text near the edit. Another syntax adds its own here.
      if ((format === "markdown" || format === "quarto") && Number.isInteger(step.from) &&
          [touchesMarkdownEntity, touchesRawLatex, leavesShortcodeLink, touchesVideo, touchesExample].some(touches => touches(doc, step.from, step.to) ||
            touches(transaction.doc, transaction.mapping.slice(index).map(step.from, -1),
              transaction.mapping.slice(index).map(step.to, 1)))) return true;
      if ((format === "markdown" || format === "quarto") && Number.isInteger(step.from) &&
          touchesMetadataBlock(transaction.doc, transaction.mapping.slice(index).map(step.from, 1))) return true;
      if ((format === "markdown" || format === "quarto") &&
          changesMarkdownReferences(step, doc, transaction.docs[index + 1] ?? transaction.doc)) return true;
      if ((format === "markdown" || format === "quarto") && step.slice && step.to > pos && joinsStyleMarkers(doc, pos, step.to)) return true;
      if (declaration(old, format)) return true;
      if (format === "typst" && changesTypstRotatedLabel(step, doc)) return true;
      if (format === "typst" && (typstListRowsChanged(transaction, index, doc, pos, step, old) ||
          escapesInTypstList(step, transaction.docs[index + 1] ?? transaction.doc))) return true;
      if ((format === "latex" || format === "typst") && restylesInlineAtom(step, doc)) return true;
      if (format === "latex" && locksLatexEscape(transaction.docs[index + 1] ?? transaction.doc, pos, step.slice ? pos + step.slice.size : step.to)) return true;
      // A break beside a Markdown dash run can turn it from text into one symbol, or back.
      if ((format === "markdown" || format === "quarto") && step.slice?.openStart && step.slice.openEnd &&
          doc.resolve(pos).parent.content.content.some(node => (node.isText ? node.text : node.attrs.raw || "").includes("--"))) return true;
      if (step.to > pos && addsOuterPipe(transaction.docs[index + 1] ?? transaction.doc, pos)) return true;
      // An emptied wrapper stays between a command and text the command would take.
      if (step.to > pos && step.slice && !step.slice.size && commandTakesNext(doc, pos, step.to, format)) return true;
      if (format === "latex" && leavesStarFirst((transaction.docs[index + 1] ?? transaction.doc).resolve(pos))) return true;
      // The source gained a terminator after the command, which the atom owns.
      if (format === "latex" && followsControlWordAtom(transaction.docs[index + 1] ?? transaction.doc, pos)) return true;
      if (format === "latex" && Number.isInteger(step.from) && (changesLatexItems(doc, step) ||
          leavesBracketFirstInItem(transaction.docs[index + 1] || transaction.doc, pos, pos + (step.slice?.size || 0)))) return true;
      // Removing a leading atom can leave an empty optional title or move
      // the next space into a LaTeX list marker. Preserve the source splice.
      if (format === "latex" && old?.isInline && old.isAtom && step.to > pos &&
          !step.slice?.content?.size && doc.resolve(pos).parentOffset === 0) return true;
      // A narrative locator is only special while it follows its citation.
      // Reparse after the citation atom changes so a detached [locator] becomes
      // ordinary source text instead of retaining a stale hidden-wrapper mark.
      if ((format === "markdown" || format === "quarto") && old?.type.name === "citation" && old.attrs.narrative && step.to > pos) return true;
      // A shortcut label edit adds an explicit reference key and changes its source mapping.
      if ((format === "markdown" || format === "quarto") &&
          old?.marks.some(mark => mark.type.name === "link" && mark.attrs.sourceId?.startsWith("markdown-shortcut:"))) return true;
      if (format === "latex" && old?.type.name === "raw_inline" && /^\\[A-Za-z@]+[ \t]+[A-Za-z0-9]$/.test(old.attrs.value)) return true;
      if (format === "typst" && old?.type.name === "raw_inline" && isTypstEmptyBoxAtom(old.attrs.value)) return true;
      if (format === "typst" && changesTypstScript(step, doc)) return true;
      // Caption edits change the native option text and all subsequent cell offsets.
      if (format === "quarto") {
        if (old?.type.name === "quarto_cell" && transaction.getMeta?.("quartoCellEdit")?.field !== "body") return true;
        const resolved = doc.resolve(pos);
        for (let depth = resolved.depth; depth > 0; depth--) {
          if (["quarto_cell", "raw_block"].includes(resolved.node(depth).type.name)) return true;
        }
      }
      // Removing a block may also transfer its separator to a preceding raw block.
      if (old?.isBlock && step.to === pos + old.nodeSize && !step.slice?.content?.size &&
          (doc.resolve(pos).depth > 0 || doc.resolve(pos).nodeBefore?.type.name === "raw_block" || holdsNothing(old) ||
           // Two Typst lists with nothing between them read back as one.
           format === "typst" && isAnyTypstList(doc.resolve(pos).nodeBefore) && isAnyTypstList(doc.nodeAt(step.to)))) return true;
      // Deleting a raw block changes who owns its surrounding whitespace.
      // Removing a styled atom can also leave an empty native wrapper.
      if (step.to > pos && (old?.type.name === "raw_block" ||
          (old?.type.name === "raw_inline" && old.marks.length))) return true;
      const slice = step.slice?.content;
      let found = false;
      slice?.forEach?.(node => { if (declaration(node, format)) found = true; });
      if (found) return true;
    }
  }
  return false;
}

/** Update derived resume ordinals without replacing list content or moving the caret. */
export function applyLatexResumeOrdinalUpdate(tr, parsedDoc) {
  const visit = (current, parsed, pos) => {
    if (current.type !== parsed.type || current.childCount !== parsed.childCount) return;
    if (current.type.name === "ordered_list" && current.attrs.format === "latex" &&
        current.attrs.displayStart !== parsed.attrs.displayStart) {
      tr.setNodeMarkup(pos, current.type, { ...current.attrs, displayStart: parsed.attrs.displayStart }, current.marks);
    }
    let offset = 0;
    for (let index = 0; index < current.childCount; index++) {
      const child = current.child(index), parsedChild = parsed.child(index);
      visit(child, parsedChild, pos + 1 + offset);
      offset += child.nodeSize;
    }
  };
  visit(tr.doc, parsedDoc, -1);
  return tr;
}

/** Apply only changed blocks, working backwards so each original offset stays valid. */
export function applyProjectionUpdate(tr, doc) {
  const previous = children(tr.doc), next = children(doc);
  let end = tr.doc.content.size;
  if (previous.length === next.length) {
    for (let i = previous.length - 1; i >= 0; i--) {
      const start = end - previous[i].nodeSize;
      if (!previous[i].eq(next[i])) {
        if (previous[i].type === next[i].type && previous[i].content.eq(next[i].content)) {
          tr.setNodeMarkup(start, next[i].type, next[i].attrs, next[i].marks);
        } else tr.replaceWith(start, end, next[i]);
      }
      end = start;
    }
  } else {
    let start = 0, prefix = 0, suffix = 0;
    while (prefix < Math.min(previous.length, next.length) && previous[prefix].eq(next[prefix])) start += previous[prefix++].nodeSize;
    while (suffix < Math.min(previous.length, next.length) - prefix &&
        previous[previous.length - 1 - suffix].eq(next[next.length - 1 - suffix])) {
      end -= previous[previous.length - 1 - suffix++].nodeSize;
    }
    tr.replaceWith(start, end, next.slice(prefix, next.length - suffix));
  }
  for (const [key, value] of Object.entries(doc.attrs)) {
    if (tr.doc.attrs[key] !== value) tr.setDocAttribute(key, value);
  }
  return tr;
}

/** Map a native source offset through validated base-coordinate splices. */
export function mapSourceOffset(offset, changes, assoc = 1) {
  if (!Number.isInteger(offset)) return null;
  let delta = 0;
  for (const change of [...(changes || [])].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const start = change.from + delta;
    const end = start + change.insert.length;
    if (offset < change.from) break;
    if (offset <= change.to) return assoc < 0 ? start : end;
    delta += change.insert.length - (change.to - change.from);
  }
  return offset + delta;
}

export function sourceChangeBetween(before, after) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let suffix = 0;
  while (suffix < before.length - from && suffix < after.length - from &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
  return [{
    from,
    to: before.length - suffix,
    expected: before.slice(from, before.length - suffix),
    insert: after.slice(from, after.length - suffix),
  }];
}
