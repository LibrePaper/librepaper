import { projectComments } from "../prosemirror-shared/comments.js";
import { sourceChangeBetween } from "./context-reconcile.js";
import { blankEnd, blankStart, fingerprint, isBlankText, joinChangesAtSameStart, nativeNewline } from "../prosemirror-shared/native.js";
import { isAnyTypstList } from "./typst-lists.js";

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
// A heading chosen for a blank paragraph stays blank until it has a title.
const isText = node => ["paragraph", "heading"].includes(typeName(node));
const isList = node => ["bullet_list", "ordered_list"].includes(typeName(node));
const kids = node => Array.isArray(node.content) ? node.content : node.content?.content || [];
/** The paragraph of a list that has only that, as one just made from a blank paragraph; otherwise the node itself. */
const textIn = node => isList(node) && kids(node).length === 1 && kids(kids(node)[0]).length === 1 ? kids(kids(node)[0])[0] : node;
/** The distance from a blank's start to its caret. */
const caretIn = node => isList(node) ? 3 : 1;
/** An empty paragraph, heading or list that owns nothing but blank source. */
const isBlank = node => isText(textIn(node)) && !textIn(node).childCount && isGap(node.attrs.raw);
const isEmpty = node => isText(textIn(node)) && !textIn(node).content.size;
const neighbourType = node => node && isBlank(node) ? "paragraph" : typeName(body(node));
/** What a blank keeps of the live node: a heading's level and command. */
const blankKind = ({ type, attrs: { level, command, bookLike } }) => ({ type: type.name, attrs: type.name === "heading" ? { level, command, bookLike } : {} });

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
  const nodes = blanks.map(({ text, type = "paragraph", attrs }, i) => {
    const at = offsets[i], end = i + 1 < blanks.length ? Math.max(from, Math.min(offsets[i + 1], limit)) : Math.max(from, limit);
    const paragraph = {
      type: isList({ type }) ? "paragraph" : type,
      attrs: { ...attrs, raw: gap.slice(from, end), format, leading: gap.slice(from, at), trailing: gap.slice(Math.min(at + text.length, end), end) },
      ...(text ? { content: [{ type: "text", text }] } : {}),
    };
    paragraph.attrs.original = fingerprint(paragraph);
    from = end;
    return isList({ type })
      ? { type, attrs: { raw: paragraph.attrs.raw, format }, content: [{ type: "list_item", attrs: { format }, content: [paragraph] }] } : paragraph;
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

/** A paragraph emptied up to a space, or a title that lost its first word, starts with blanks that the parser hides. */
function showLeadingSpaces(paragraph, live) {
  const title = paragraph.type === "heading", shown = live.firstChild;
  const leading = title ? /^\s*(?:#{1,6}|=+)[ \t]([ \t]*)/.exec(paragraph.attrs?.raw || "")?.[1] || "" : paragraph.attrs?.leading || "";
  const blank = shown?.isText && !shown.marks.length ? /^[^\S\r\n]*/.exec(shown.text)[0] : "";
  if (!blank || !paragraph.content?.length || !leading.endsWith(blank)) return false;
  const [first, ...rest] = paragraph.content;
  if (!title) paragraph.attrs.leading = leading.slice(0, -blank.length);
  paragraph.content = first.type === "text" && !first.marks?.length
    ? [{ ...first, text: blank + first.text }, ...rest] : [{ type: "text", text: blank }, first, ...rest];
  paragraph.attrs.original = fingerprint(paragraph);
  return true;
}

/** Spaces typed at the end of a title, before its attributes, closing #s or label, which the parser hides. */
function showTrailingSpaces(heading, live) {
  const { raw = "", optional } = heading.attrs || {}, blank = /[ \t]*$/.exec(live.lastChild?.text || "")[0];
  const spaces = optional && /^\s*#{1,6}[ \t]/.test(raw) ? /^[ \t]*(?=[ \t])/.exec(optional)?.[0]
    : /^\s*=+[ \t].*?([ \t]*)(?=[ \t]<[^<>\s]+>[ \t]*(?:\r?\n|$)|\r?\n[ \t]*<[^<>\s]+>)/.exec(raw)?.[1];
  if (!blank || !heading.content?.length || !spaces?.startsWith(blank)) return false;
  if (optional) heading.attrs.optional = optional.slice(blank.length);
  heading.content = [...heading.content, { type: "text", text: blank }];
  heading.attrs.original = fingerprint(heading);
  return true;
}

const withoutBlanks = value => isBlankText(value) ? "" : value.slice(blankStart(value).length, value.length - blankEnd(value).length);

/** The rows from `first` to `last` of a list container, as the parser reads them alone: without nesting they are a plain list. */
function containerPart({ attrs, content, ...list }, first, last = content.length) {
  const start = at => attrs.raw.lastIndexOf("\n", attrs.listRanges[at].from - 1) + 1, from = first && start(first);
  const raw = attrs.raw.slice(from, last < content.length ? start(last) : undefined), rows = content.slice(first, last);
  const ranges = attrs.listRanges.slice(first, last).map(range => ({ ...range, from: range.from - from, to: range.to - from }));
  // The parser also shows a list that starts indented as a plain one.
  const row = /^[ \t]/.test(raw) ? /^[ \t]*[-+][ \t]/ : /^[-+][ \t]/;
  const plain = rows.every(({ type }) => type === "paragraph") && raw.split("\n").every(line => !line.trim() || row.test(line));
  const half = plain ? { type: kindOf(raw), attrs: { format: attrs.format, raw }, content: rows.map(({ content: text }, index) => ({
    type: "list_item", attrs: { format: attrs.format, raw: raw.slice(raw.lastIndexOf("\n", ranges[index].from - 1) + 1, ranges[index].from) }, content: [{ type: "paragraph", content: text }],
  })) } : { ...list, content: rows, attrs: { ...attrs, raw, leading: /^\s*/.exec(raw)[0], trailing: /\s*$/.exec(raw)[0],
    bodyStart: ranges[0].from, bodyEnd: ranges.at(-1).to, listRanges: ranges } };
  half.attrs.original = fingerprint(half);
  return half;
}
const kindOf = raw => /^\s*\+/.test(raw) ? "ordered_list" : "bullet_list";
/** Typst reads lists with only blank lines between them as one list. Split it where the view has two. */
function splitList(list, count) {
  if (list.attrs.listRanges) return [containerPart(list, 0, count), containerPart(list, count)];
  let at = 0, item = 0;
  for (const row of list.attrs.raw.split(/(?<=\n)/)) {
    if (row.trim() && item++ === count) break;
    at += row.length;
  }
  const part = (raw, content, start) => {
    const half = { ...list, type: kindOf(raw), attrs: { ...list.attrs, ...start, raw }, content };
    half.attrs.original = fingerprint(half);
    return half;
  };
  const { raw, displayStart } = list.attrs;
  return [part(raw.slice(0, at), list.content.slice(0, count)),
    part(raw.slice(at), list.content.slice(count), list.type === kindOf(raw.slice(at)) && list.type === "ordered_list" ? { displayStart: (displayStart || 1) + count } : {})];
}
/**
 * Whether only blanks separate the list at `index` from another list, where `items` are those that the parser joined.
 * An emptied list whose marker is still in the source is not a blank: it has an item without text.
 */
function meetsList(live, index, items) {
  const list = live.child(index), textOf = item => typeName(item) === "list_item" ? kids(item)[0] : item;
  const owns = (node, item) => !isEmpty(node) || !kids(textOf(item)).length;
  if (!isAnyTypstList(list) || !owns(list, items[0])) return false;
  while (++index < live.childCount) {
    const next = live.child(index);
    if (isAnyTypstList(next) && owns(next, items[list.childCount])) return true;
    if (!isEmpty(next)) return false;
  }
  return false;
}

function exposeChildren(node, live, format) {
  const parsed = node.content ||= [];
  const runs = [], pairs = [];
  let before = null, joined = -1;
  live.forEach((child, _offset, index) => {
    // A list that reads back as part of the one before it.
    if (index <= joined) {
      before = child;
      return;
    }
    const at = pairs.length, rows = format === "typst" && node.type === "doc" && isAnyTypstList(parsed[at]) ? kids(parsed[at]) : [];
    for (let last = index, count = child.childCount; rows.length > count && meetsList(live, last, rows.slice(count - live.child(last).childCount));) {
      const halves = splitList(parsed[at], count), list = live.child(last), next = live.child(last + 1), tail = list.attrs.raw ?? "";
      // Without the blank between them, only a list that the button made stays apart from one of its kind.
      // After a blank that the user removed, the source has more blank lines than the live list.
      if (isEmpty(next) && (!isList(next) || isBlankText(next.attrs.raw ?? "")) || isList(next) && next.type === list.type &&
          (isBlankText(tail) || newlines(blankEnd(halves[0].attrs.raw)) <= newlines(blankEnd(tail)))) {
        parsed.splice(at, 1, ...halves);
        break;
      }
      joined = ++last;
      count += next.childCount;
    }
    const next = parsed[at];
    const block = node.type === "doc" ? textIn(child) : child;
    const text = block.type.name === "paragraph" || node.type === "doc" && block.type.name === "heading" ? block.textContent : null;
    const nothing = text != null && !text.trim() && block.content.size === text.length && !block.firstChild?.marks.length;
    // A paragraph that the source does have, such as \noindent or a no-break space, pairs up.
    const own = next?.type === child.type.name ? kids(textIn(next)).map(part => part.text ?? "\ufffc").join("") : null;
    if (!nothing || own != null && withoutBlanks(own) === withoutBlanks(text)) {
      pairs.push([next, child]);
      before = child;
      return;
    }
    const { leading, trailing } = block.attrs;
    const blank = { ...blankKind(child), text, leading: isGap(leading) ? leading : "", trailing: isGap(trailing) ? trailing : "" };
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
    if (isText(child)) {
      if (node.type !== "list_item" && showLeadingSpaces(child, shown)) changed = true;
      if (child.type === "heading" && showTrailingSpaces(child, shown)) changed = true;
    }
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
  } else if (entry.from + caretIn(entry.node) !== pos) return null;
  const offset = map.toSource(pos, 1);
  if (!Number.isInteger(offset)) return null;
  return { offset, previous: neighbourType(previous), next: neighbourType(next), nested, sibling };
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
  let pos = before.doc.content.findDiffStart(after.doc.content);
  if (pos == null) return changes;
  const $pos = before.doc.resolve(pos), list = $pos.depth ? $pos.node(1) : null;
  if (list && isList(list) && isEmpty(list)) pos = $pos.before(1) + caretIn(list);
  if (!blankParagraphAt(map, pos)) return changes;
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

// Only the document itself can have a blank heading or list. See exposeChildren.
function sameBesidesBlanks(nodes, parsed, next, nested = false) {
  const hidden = node => isEmpty(node) && (!nested || typeName(node) === "paragraph");
  const kept = nodes.map((node, index) => [node, parsed[index]]).filter(([node, own]) => own && !(hidden(node) && isBlank(own)));
  const shown = next.filter(node => !hidden(node));
  return kept.length === shown.length && kept.every(([node, own], index) => {
    const other = shown[index];
    if (node.eq(other)) return true;
    if (node.type !== other.type) return false;
    // A join can give the text that follows a blank paragraph that paragraph's attributes.
    if (node.type.name === "paragraph") return node.content.eq(other.content);
    return nests(node) && node.sameMarkup(other) && sameBesidesBlanks(childrenOf(node), childrenOf(own), childrenOf(other), true);
  });
}

/** Whether an edit only adds, removes or restyles blank paragraphs, which the source does not hold. */
export function onlyBlankParagraphsDiffer({ before, after, window, map }) {
  const delta = after.doc.content.size - before.doc.content.size;
  if (delta % 2 || !delta && !window.oldChanged.some(({ node }) => isEmpty(node))) return false;
  const owners = window.oldChanged.map(block => map.blocks.find(entry => entry.from === block.from && entry.to === block.to)?.node);
  return owners.every(Boolean) && sameBesidesBlanks(window.oldChanged.map(block => block.node), owners, window.newChanged.map(block => block.node));
}

/** Write a blank heading or list with its first text or pasted paragraphs, and remove the marker of a heading that loses its last text. */
export function blankHeadingPlan({ window, map, source, format, serializeBlock }) {
  const [old] = window.oldChanged, nodes = window.newChanged.map(block => block.node), [next] = nodes;
  if (window.oldChanged.length !== 1 || typeName(next) !== "heading" && !(next && isList(next))) return null;
  const blank = isEmpty(old.node) && old.node.sameMarkup(next) ? blankParagraphAt(map, old.from + caretIn(old.node)) : null;
  if (blank) {
    const simple = node => isText(textIn(node)) || isList(node) && kids(node).every(item => kids(item).length === 1);
    if (!nodes.every(simple) || textIn(next).content.content.every(child => child.isText && !child.text.trim())) return { reason: "blank-heading-without-text" };
    const insert = nodes.filter(node => !isEmpty(node)).map(node => serializeBlock(node, blankKind(node).attrs)).join("\n\n").replaceAll("\n", nativeNewline(source));
    return [{ from: blank.offset, to: blank.offset, expected: "", insert }];
  }
  // In `## {#id}`, the first text also needs a space after it.
  const at = nodes.length === 1 && typeName(old.node) === "heading" && isEmpty(old.node) && old.node.sameMarkup(next) ? map.toSource(old.from + 1, 1) : null;
  if (at != null && "{#<".includes(source[at] || " ")) {
    return [{ from: at, to: at, expected: "", insert: `${serializeBlock(next, blankKind(next).attrs).replace(/^(?:#+|=+) /, "")} ` }];
  }
  const entry = map.blocks.find(block => block.from === old.from && block.to === old.to);
  if (nodes.length !== 1 || next.content.size || typeName(entry?.node) !== "heading" || entry.node.attrs.optional || entry.node.attrs.label) return null;
  // A marker alone reads back as prose. LaTeX keeps an empty \section{}.
  const raw = rawOf(entry.node), [, lead, expected] = /^(\s*)((?:#{1,6}|=+)[ \t][^\r\n]*)\s*$/.exec(raw) || [];
  if (!expected || !source.startsWith(raw, entry.start)) return null;
  return [{ from: entry.start + lead.length, to: entry.start + lead.length + expected.length, expected, insert: "" }];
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
  const { $head } = selection, block = $head.depth ? $head.node(1) : null;
  if (!selection.empty || !block || textIn(block) !== $head.parent || !isText($head.parent)) return null;
  const offset = map.toSource($head.pos, 1);
  if (!Number.isInteger(offset)) return null;
  const [left, right] = movedOffsets(before, after, changes, offset);
  // An emptied list can still have its marker in the source, and the caret after it.
  const marked = isList(block) && map.blocks.some(entry => entry.from === $head.before(1) && !isBlank(entry.node));
  const emptied = !marked && isEmpty($head.parent) && isBlankText(after.slice(left, right));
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
      const caretOf = entry => entry.from + caretIn(entry.node), distance = entry => Math.abs(snapshot.map.toSource(caretOf(entry), 1) - end);
      return { snapshot, caret: caretOf(gap.blanks.reduce((best, entry) => distance(entry) < distance(best) ? entry : best)) };
    }
    const json = snapshot.doc.toJSON();
    const place = value => value === projection.text.slice(gap.from, gap.to) ? [at - gap.from] : null;
    if (!insertBlanks(json, gap.index, [{ ...blankKind(block), text: "" }], place, format)) continue;
    const doc = snapshot.doc.type.schema.nodeFromJSON(json);
    let caret = caretIn(block);
    for (let index = 0; index < gap.index; index++) caret += doc.child(index).nodeSize;
    return { snapshot: snapshots.set(after, doc), caret };
  }
  return null;
}
