import { projectComments } from "./comments.js";
import { sourceChangeBetween } from "./context-reconcile.js";
import { blankEnd, blankStart, fingerprint, isBlankText, joinChangesAtSameStart, nativeNewline } from "./native.js";

// The source has no text for a paragraph that the user emptied, so a fresh parse
// has one block less than the view. The functions here give such a paragraph a
// place in the blank gap between its neighbours and plan the text typed there.

const METADATA = new Set(["metadata_title", "metadata_field"]);
const typeName = node => node?.type?.name ?? node?.type;
const isGap = value => typeof value === "string" && isBlankText(value);
const newlines = value => value.split("\n").length - 1;
const childrenOf = node => { const out = []; node.forEach(child => out.push(child)); return out; };
const body = node => node && !METADATA.has(typeName(node)) ? node : null;
const rawKey = node => typeof node.attrs?.raw === "string" ? "raw" : typeName(node) === "raw_block" ? "value" : null;
const rawOf = node => { const key = rawKey(node); return key ? String(node.attrs[key] ?? "") : ""; };
/** Blank source after a block's text. Trailing spaces that the view shows are text. `wide` counts no-break spaces too. */
function tailOf(node, wide = false) {
  const raw = rawOf(node), { trailing } = node.attrs || {};
  return typeName(node) === "paragraph" && isGap(trailing) && raw.endsWith(trailing) ? trailing : wide ? raw.slice(raw.trimEnd().length) : blankEnd(raw);
}
function leadOf(node, wide = false) {
  const raw = rawOf(node), { leading } = node.attrs || {};
  return typeName(node) === "paragraph" && isGap(leading) && raw.startsWith(leading) ? leading : wide ? raw.slice(0, raw.length - raw.trimStart().length) : blankStart(raw);
}

/** Nodes whose children own consecutive source, so that one more child can be mapped. */
function nests(node) {
  const { attrs = {} } = node, type = typeName(node);
  if (type === "list_item") return true;
  if (type === "bullet_list" || type === "ordered_list") return attrs.format === "latex";
  return type === "container" && attrs.sourceRanges == null && attrs.listRanges == null && attrs.figureRanges == null &&
    !/table|^(?:ifthenelse|cventry|letter)$/.test(attrs.environment || "");
}
/** An empty paragraph that owns nothing but blank source. */
const isBlank = node => typeName(node) === "paragraph" && !node.childCount && isGap(node.attrs.raw);
const isEmpty = node => typeName(node) === "paragraph" && !node.content.size;

/**
 * Newlines needed between text typed into a blank paragraph and its neighbour.
 * One is enough where the neighbour ends its own line for every reader.
 */
function newlinesNeeded(neighbour, after, format, edge) {
  if (!neighbour) return edge;
  if (neighbour === "paragraph" || neighbour === "raw_block") return 2;
  return format === "latex" || format === "typst" || !after && neighbour === "heading" ? 1 : 2;
}

/**
 * Offsets in `gap` for a run of blank paragraphs. The live document still holds
 * the blanks around an emptied paragraph, which give its exact old place. Where
 * they do not fit any more, take the first place with enough newlines before it.
 */
function placeBlanks(gap, blanks, liveTail, first, hasNext) {
  const lines = [...gap.matchAll(/\n/g)].map(match => match.index + 1);
  const offsets = [];
  let floor = 0, wanted = liveTail;
  for (const [index, { text, leading, trailing }] of blanks.entries()) {
    const need = index ? 2 : first;
    const enough = at => newlines(gap.slice(floor, at)) >= need;
    const fits = at => at >= floor && gap.startsWith(text, at) && (text || !/[ \t]/.test(gap[at] || "")) &&
      (!hasNext || at + text.length < gap.length);
    wanted += leading;
    let at = gap.startsWith(wanted) && enough(wanted.length) && fits(wanted.length) ? wanted.length : null;
    if (at == null) {
      const options = [floor, ...lines].filter(fits);
      at = options.find(enough) ?? options.at(-1) ?? null;
    }
    if (at == null) {
      if (text) return null;
      at = gap.length;
    }
    offsets.push(at);
    floor = at + text.length;
    wanted = gap.slice(0, floor) + trailing;
  }
  return offsets;
}

/**
 * Insert a run of blank paragraphs before child `index` of a parsed node. The
 * blanks after the first one move from the previous block to them, so each byte
 * keeps one owner. Blanks that another kind of block has in front stay there.
 */
function insertBlanks(node, index, blanks, place, format) {
  const parsed = node.content ||= [], isDoc = node.type === "doc";
  if (METADATA.has(typeName(parsed[index]))) return false;
  const previous = body(parsed[index - 1]), next = body(parsed[index]);
  const prefix = isDoc ? node.attrs.prefix || "" : "";
  // The parser gives a paragraph of only no-break spaces to its neighbour.
  const wide = blanks.some(({ text }) => !isBlankText(text));
  const tail = previous ? tailOf(previous, wide) : blankEnd(prefix), lead = next ? leadOf(next, wide) : "";
  const gap = tail + lead;
  const given = typeName(next) === "paragraph" && String(next.attrs?.leading ?? "").startsWith(lead) ? lead.lastIndexOf("\n") + 1 : 0;
  const limit = tail.length + given;
  const edge = isDoc ? Number(!isBlankText(prefix)) : Number(format !== "typst");
  const offsets = place(gap, newlinesNeeded(typeName(previous), false, format, edge), Boolean(next));
  if (!offsets || blanks.some(({ text }, i) => text && offsets[i] + text.length > limit)) return false;

  const start = Math.min(offsets[0], tail.length);
  let from = start;
  const nodes = blanks.map(({ text }, i) => {
    const at = offsets[i], end = i + 1 < blanks.length ? Math.max(from, Math.min(offsets[i + 1], limit)) : Math.max(from, limit);
    const paragraph = {
      type: "paragraph",
      attrs: { raw: gap.slice(from, end), format, leading: gap.slice(from, at), trailing: gap.slice(Math.min(at + text.length, end), end) },
      ...(text ? { content: [{ type: "text", text }] } : {}),
    };
    paragraph.attrs.original = fingerprint(paragraph);
    from = end;
    return paragraph;
  });
  // Attributes can be shared with a live node, so replace them.
  const moved = gap.slice(start, tail.length);
  if (moved && previous) {
    const key = rawKey(previous), { trailing } = previous.attrs;
    previous.attrs = {
      ...previous.attrs, [key]: previous.attrs[key].slice(0, -moved.length),
      ...(typeof trailing === "string" && trailing.endsWith(moved) ? { trailing: trailing.slice(0, -moved.length) } : {}),
    };
  } else if (moved) node.attrs = { ...node.attrs, prefix: prefix.slice(0, -moved.length) };
  if (given) next.attrs = { ...next.attrs, raw: next.attrs.raw.slice(given), leading: next.attrs.leading.slice(given) };
  parsed.splice(index, 0, ...nodes);
  return true;
}

/** A paragraph emptied up to a space starts with blanks that the parser hides. */
function showLeadingSpaces(paragraph, live) {
  const shown = live.firstChild, leading = paragraph.attrs?.leading || "";
  const blank = shown?.isText && !shown.marks.length ? /^[^\S\r\n]*/.exec(shown.text)[0] : "";
  if (!blank || !paragraph.content?.length || !leading.endsWith(blank)) return false;
  const [first, ...rest] = paragraph.content;
  paragraph.attrs.leading = leading.slice(0, -blank.length);
  paragraph.content = first.type === "text" && !first.marks?.length
    ? [{ ...first, text: blank + first.text }, ...rest] : [{ type: "text", text: blank }, first, ...rest];
  paragraph.attrs.original = fingerprint(paragraph);
  return true;
}

const withoutBlanks = value => isBlankText(value) ? "" : value.slice(blankStart(value).length, value.length - blankEnd(value).length);

function exposeChildren(node, live, format) {
  const parsed = node.content ||= [];
  const runs = [], pairs = [];
  let before = null;
  live.forEach(child => {
    const next = parsed[pairs.length];
    const text = child.type.name === "paragraph" ? child.textContent : null;
    const nothing = text != null && !text.trim() && child.content.size === text.length && !child.firstChild?.marks.length;
    // A paragraph that the source does have, such as \noindent or a no-break space, pairs up.
    const own = next?.type === "paragraph" ? (next.content || []).map(part => part.text ?? "\ufffc").join("") : null;
    if (!nothing || own != null && withoutBlanks(own) === withoutBlanks(text)) {
      pairs.push([next, child]);
      before = child;
      return;
    }
    const { leading, trailing } = child.attrs;
    const blank = { text, leading: isGap(leading) ? leading : "", trailing: isGap(trailing) ? trailing : "" };
    if (runs.at(-1)?.index === pairs.length) runs.at(-1).blanks.push(blank);
    else runs.push({ index: pairs.length, before: body(before), blanks: [blank] });
  });
  if (pairs.length !== parsed.length) return false;
  // The first paragraph of a list item is the item itself, so it is never a blank between blocks.
  if (node.type === "list_item" && runs.some(({ index }) => index <= (node.attrs?.hasLabel ? 1 : 0))) return false;
  let changed = false;
  for (const [child, shown] of pairs) {
    if (child.type !== shown.type.name) continue;
    // exposeCommittedItemSpaces shows the spaces before an item's text.
    if (child.type === "paragraph") changed = node.type !== "list_item" && showLeadingSpaces(child, shown) || changed;
    // An emptied title argument is not a blank paragraph of the body.
    else if (nests(child) && nests(shown)) changed = exposeChildren(child, shown, format) || changed;
  }
  for (const { index, before: shown, blanks } of runs.reverse()) {
    const liveTail = shown ? blankEnd(rawOf(shown)) : live.type.name === "doc" ? blankEnd(live.attrs.prefix || "") : "";
    changed = insertBlanks(node, index, blanks, (gap, first, hasNext) => placeBlanks(gap, blanks, liveTail, first, hasNext), format) || changed;
  }
  if (changed && node.type !== "doc" && node.attrs?.original) node.attrs.original = fingerprint(node);
  return changed;
}

/**
 * Show in a fresh parse the blank paragraphs that the committed view shows and
 * the source cannot hold, so that positions line up. A document without text
 * gets one blank paragraph with a place in the source.
 */
export function exposeBlankParagraphs(doc, live = null) {
  const { format } = doc.attrs, parsed = doc.content ||= [];
  const last = parsed.at(-1);
  const bare = last?.type === "paragraph" && last.attrs?.raw == null && !last.content?.length;
  if (bare) parsed.pop();
  if (live) exposeChildren(doc, live, format);
  if (!bare || body(parsed.at(-1))) return;
  const blanks = [{ text: "", leading: "", trailing: "" }], liveTail = blankEnd(live?.attrs.prefix || "");
  insertBlanks(doc, parsed.length, blanks, (gap, first, hasNext) => placeBlanks(gap, blanks, liveTail, first, hasNext), format);
}

/** The blank paragraph whose content starts at `pos`, with its source offset and neighbours. */
export function blankParagraphAt(map, pos) {
  const blocks = map?.blocks || [];
  let low = 0, high = blocks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (blocks[middle].to <= pos) low = middle + 1;
    else high = middle;
  }
  const entry = blocks[low];
  if (!entry || entry.from >= pos || typeof entry.node?.type?.name !== "string") return null;
  let previous = blocks[low - 1]?.node, next = blocks[low + 1]?.node, nested = false, sibling = null;
  if (!isBlank(entry.node)) {
    if (!nests(entry.node)) return null;
    const $pos = entry.node.resolve(pos - entry.from - 1);
    if (!$pos.depth || !isBlank($pos.parent)) return null;
    for (let depth = 0; depth < $pos.depth; depth++) if (!nests($pos.node(depth))) return null;
    const parent = $pos.node($pos.depth - 1), index = $pos.index($pos.depth - 1);
    // The first paragraph of a list item is the item itself.
    if (parent.type.name === "list_item" && index <= (parent.attrs.hasLabel ? 1 : 0)) return null;
    previous = parent.maybeChild(index - 1);
    next = parent.maybeChild(index + 1);
    nested = true;
    if (typeName(previous) === "paragraph") sibling = pos - previous.nodeSize;
    else if (typeName(next) === "paragraph") sibling = pos + 2;
  } else if (entry.from + 1 !== pos) return null;
  const offset = map.toSource(pos, 1);
  if (!Number.isInteger(offset)) return null;
  return { offset, previous: typeName(body(previous)), next: typeName(body(next)), nested, sibling };
}

/** The newlines that `insert` still needs around it in the blank paragraph at `pos`. */
export function blankParagraphPadding(map, pos, source, format, insert = "") {
  const blank = blankParagraphAt(map, pos);
  if (!blank) return null;
  // Hidden comments do not separate paragraphs.
  const projection = map.spans?.length ? projectComments(source, format) : null;
  const text = projection ? projection.text : source, at = projection ? projection.toProjected(blank.offset) : blank.offset;
  const head = text.slice(0, at), tail = text.slice(at);
  const headGap = blankEnd(head), tailGap = blankStart(tail);
  const edge = filled => blank.nested ? Number(format !== "typst") : Number(filled);
  // Text right after a hidden comment would join it.
  const joinsComment = source[blank.offset - 1] !== "\n" && map.spans?.some(span => span.to === blank.offset);
  const before = Math.max(newlinesNeeded(blank.previous, false, format, edge(headGap.length < head.length)) - newlines(headGap), Number(Boolean(joinsComment))) -
    newlines(blankStart(insert));
  const after = newlinesNeeded(blank.next, true, format, edge(tailGap.length < tail.length)) - newlines(tailGap) -
    newlines(blankEnd(insert));
  const newline = nativeNewline(source);
  // Text that gets its own line in a container is indented like the paragraph beside it.
  const ownLine = blank.nested && (before > 0 || headGap.endsWith("\n")), beside = ownLine && blank.sibling != null ? map.toSource(blank.sibling, 1) : null;
  const indent = Number.isInteger(beside) && !newlines(blankStart(insert))
    ? /^[ \t]*/.exec(source.slice(source.slice(0, beside).lastIndexOf("\n") + 1))[0] : "";
  // A closing bracket that was on its own line stays there.
  const closing = Number(blank.nested && !blank.next && before > 0 && headGap.endsWith("\n") && !tailGap);
  return { offset: blank.offset, before: newline.repeat(Math.max(0, before)) + indent, after: newline.repeat(Math.max(closing, after)), spare: Math.max(0, -after) };
}

/** Add the missing blank lines to the splice that fills a blank paragraph. Lines that it already has stay single. */
export function padBlankParagraph({ changes, before, after, map, source, format }) {
  const pos = before.doc.content.findDiffStart(after.doc.content);
  if (pos == null || !blankParagraphAt(map, pos)) return changes;
  const newline = nativeNewline(source);
  return joinChangesAtSameStart(changes).flatMap(change => {
    const padding = blankParagraphPadding(map, pos, source, format, change.insert);
    if (change.from !== padding.offset || change.to !== change.from || !change.insert) return [change];
    const filled = { ...change, insert: padding.before + change.insert };
    // After the next line ending, so that the caret maps to the end of the text.
    if (padding.after && source.startsWith(newline, change.from)) {
      const at = change.from + newline.length;
      return [filled, { from: at, to: at, expected: "", insert: padding.after }];
    }
    // At the end of a div, the blank lines added before the text are already there after it.
    const moved = newline.repeat(Math.min(newlines(padding.before), padding.spare)), at = change.from + newline.length;
    if (moved && source.startsWith(newline + moved, change.from)) {
      return [filled, { from: at, to: at + moved.length, expected: moved, insert: "" }];
    }
    return [{ ...filled, insert: filled.insert + padding.after }];
  });
}

function sameBesidesBlanks(nodes, parsed, next) {
  const kept = nodes.map((node, index) => [node, parsed[index]]).filter(([node, own]) => own && !(isEmpty(node) && isBlank(own)));
  const shown = next.filter(node => !isEmpty(node));
  return kept.length === shown.length && kept.every(([node, own], index) => {
    const other = shown[index];
    if (node.eq(other)) return true;
    if (node.type !== other.type) return false;
    // A join can give the text that follows a blank paragraph that paragraph's attributes.
    if (node.type.name === "paragraph") return node.content.eq(other.content);
    return nests(node) && node.sameMarkup(other) && sameBesidesBlanks(childrenOf(node), childrenOf(own), childrenOf(other));
  });
}

/** Whether an edit only adds or removes blank paragraphs, which the source does not hold. */
export function onlyBlankParagraphsDiffer({ before, after, window, map }) {
  const delta = after.doc.content.size - before.doc.content.size;
  if (!delta || delta % 2) return false;
  const owners = window.oldChanged.map(block => map.blocks.find(entry => entry.from === block.from && entry.to === block.to)?.node);
  return owners.every(Boolean) && sameBesidesBlanks(window.oldChanged.map(block => block.node), owners, window.newChanged.map(block => block.node));
}

/**
 * Whether the blank paragraph that Enter added stays blank through `applied`.
 * The pending-paragraph planner owns it until then, with its first text or a
 * paste. After any other change it belongs to the committed view, like an emptied one.
 * In a container that needs a block before it and a parent that `nests`; where
 * this says no, withdrawPending takes the paragraph out of the view again.
 */
export function pendingBlankStays(pending, applied, before, after) {
  const meta = pending[0]?.getMeta("pendingParagraph");
  if (pending.length !== 1 || meta?.action !== "create" || !Number.isInteger(meta.pos)) return false;
  const $pos = pending[0].before.resolve(meta.pos), { depth, nodeBefore } = $pos;
  if (depth && (!nodeBefore || /title$/.test(nodeBefore.attrs.command || ""))) return false;
  for (let at = depth; at > 0; at--) if (!nests($pos.node(at))) return false;
  if (applied.some(transaction => transaction.getMeta("pendingParagraph")?.action === "cancel")) return false;
  const pos = applied.reduce((at, transaction) => transaction.mapping.map(at, 1), meta.pos);
  return (depth ? after.content.size < before.content.size : after.childCount < before.childCount) || isEmpty(after.nodeAt(pos));
}

/** Where a source offset goes: before and after any text inserted exactly there. */
function movedOffsets(before, after, changes, offset) {
  if (changes?.mapPos) return [changes.mapPos(offset, -1), changes.mapPos(offset, 1)];
  const [{ from, to, insert }] = sourceChangeBetween(before, after);
  if (offset < from) return [offset, offset];
  return offset > to ? [offset + insert.length - to + from, offset + insert.length - to + from] : [from, from + insert.length];
}

/** The blank gap between top-level blocks that holds a projected offset, or null inside a block. */
function gapAt({ doc, map }, length, at) {
  const header = doc.attrs.prefix.length - blankEnd(doc.attrs.prefix).length;
  const gap = { index: 0, from: header, to: length - doc.attrs.suffix.length, openStart: !header, openEnd: true, blanks: [] };
  for (const [index, entry] of map.blocks.entries()) {
    if (!body(entry.node)) { gap.index = index + 1; continue; }
    if (isBlank(entry.node)) { gap.blanks.push(entry); continue; }
    const start = entry.projectedStart ?? entry.start;
    if (!Number.isInteger(start)) return null;
    const from = start + leadOf(entry.node).length, to = start + rawOf(entry.node).length - tailOf(entry.node).length;
    if (from >= at) return { ...gap, to: from, openEnd: false };
    if (to > at) return null;
    Object.assign(gap, { index: index + 1, from: to, openStart: false, blanks: [] });
  }
  return gap;
}

/**
 * Undo, redo or a remote edit can leave the caret's paragraph without text.
 * Keep a blank paragraph there, so that the next text does not land in another
 * block. Returns the snapshot that shows it and the caret in it, or null when
 * the caret's source is in another block.
 */
export function keepBlankParagraph({ snapshots, snapshot, selection, map, before, after, changes, format }) {
  const { $head } = selection;
  if (!selection.empty || $head.depth !== 1 || $head.parent.type.name !== "paragraph") return null;
  const offset = map.toSource($head.pos, 1);
  if (!Number.isInteger(offset)) return null;
  const [left, right] = movedOffsets(before, after, changes, offset);
  const emptied = isEmpty($head.parent) && isBlankText(after.slice(left, right));
  const projection = projectComments(after, format);
  for (const end of new Set([right, left])) {
    const at = projection.toProjected(end);
    const gap = Number.isInteger(at) ? gapAt(snapshot, projection.text.length, at) : null;
    if (!gap || at < gap.from || at > gap.to) continue;
    // Beside a neighbour's text, the caret belongs to the neighbour.
    const inside = (gap.openStart || projection.text.slice(gap.from, at).includes("\n")) &&
      (gap.openEnd || projection.text.slice(at, gap.to).includes("\n"));
    if (!inside && !emptied) continue;
    if (gap.blanks.length) {
      const distance = entry => Math.abs(snapshot.map.toSource(entry.from + 1, 1) - end);
      return { snapshot, caret: gap.blanks.reduce((best, entry) => distance(entry) < distance(best) ? entry : best).from + 1 };
    }
    const json = snapshot.doc.toJSON();
    const place = value => value === projection.text.slice(gap.from, gap.to) ? [at - gap.from] : null;
    if (!insertBlanks(json, gap.index, [{ text: "" }], place, format)) continue;
    const doc = snapshot.doc.type.schema.nodeFromJSON(json);
    let caret = 1;
    for (let index = 0; index < gap.index; index++) caret += doc.child(index).nodeSize;
    return { snapshot: snapshots.set(after, doc), caret };
  }
  return null;
}
