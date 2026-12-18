import { walkInline } from "./inline-walk.js";
import { figureNoteRange, parseLatexSubfigureCaptions } from "./latex-figure.js";
import { htmlTextSourceOffsets } from "./markdown-html-table.js";
import { balancedGroupEnd as findBalanced } from "../prosemirror-shared/inline-scanner.js";
import { projectComments, advanceCommentProjection } from "../prosemirror-shared/comments.js";
import { latexListParts } from "../prosemirror-shared/advanced.js";
import { parseQuartoCallout } from "./callouts.js";
import { parseLatexHeading, parseTypstHeading } from "./headings.js";
import { metadataFieldsFor } from "./source-edit.js";
import { listTrail, parseNestedListTree } from "./markdown-lists.js";
import { isBlankText } from "../prosemirror-shared/native.js";
import { quartoCaption, quartoVisibleTextFields } from "./quarto-caption.js";
import { nativeDivBodyBounds } from "./markdown-native-div.js";
// Position translation between the ProseMirror document and its original
// native source. The parser-owned raw slices are consumed in order; text is
// never located by searching for a matching word.

const typeOf = node => node.type?.name || node.type;
const childrenOf = node => Array.isArray(node.content) ? node.content : node.content?.content || [];
const rawOf = node => node.attrs?.raw ?? (typeOf(node) === "raw_block" ? node.attrs?.value : null);
const sizeOf = node => node.nodeSize;
const isText = node => node.isText || node.type?.name === "text";
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const positionMapInternals = new WeakMap();
const projectedMapInternals = new WeakMap();

const indexed = key => /^(?:0|[1-9]\d*)$/.test(String(key));
function shiftedArray(source, shift) {
  return new Proxy(source, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (!indexed(key)) return value;
      return shift(value, Number(key));
    },
  });
}

function makePositionMap(data) {
  const { visualPoints, sourcePoints, textIntervals, wrapperTokens, blocks, failedVisualAt, failedSourceAt } = data;
  const lowerBound = (items, key, value) => {
    let low = 0, high = items.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (items[middle][key] < value) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const literal = (key, value) => {
    const index = lowerBound(textIntervals, key, value);
    return textIntervals[index]?.[key] === value ? textIntervals[index] : textIntervals[index - 1];
  };
  const choose = (items, key, value, association) => {
    const index = lowerBound(items, key, value);
    const exact = [];
    for (let i = index; i < items.length && items[i][key] === value; i++) exact.push(items[i]);
    if (exact.length) {
      // A styled atom's edges share positions with its wrapper's hidden tokens.
      const atoms = exact.filter(item => item.atom);
      if (atoms.length) return association < 0 ? atoms[0] : atoms[atoms.length - 1];
      exact.sort((a, b) => a.association - b.association);
      return association < 0 ? exact[0] : exact[exact.length - 1];
    }
    if (key === "visual") return null;
    return association < 0 ? items[index - 1] ?? null : items[index] ?? null;
  };
  if (!data.sorted) {
    wrapperTokens.sort((a, b) => a.visual - b.visual || a.from - b.from || a.to - b.to);
    visualPoints.sort((a, b) => a.visual - b.visual || a.association - b.association);
    sourcePoints.sort((a, b) => a.source - b.source || a.association - b.association);
  }
  const tokensAt = pos => {
    const tokens = [];
    if (!Number.isInteger(pos) || failedVisualAt != null && pos >= failedVisualAt) return tokens;
    for (let index = lowerBound(wrapperTokens, "visual", pos); index < wrapperTokens.length && wrapperTokens[index].visual === pos; index++) tokens.push(wrapperTokens[index]);
    return tokens;
  };
  return {
    blocks,
    wrapperEdges(pos) {
      return tokensAt(pos).map(({ from, to, open, close, opening }) => ({ from, to, open, close, opening }));
    },
    wrapperAt(from, to) {
      if (to < from) return null;
      const closes = new Map(tokensAt(to).filter(token => !token.opening).map(token => [token.id, token]));
      let inner = null, parent = null;
      for (const token of tokensAt(from).reverse()) {
        const close = token.opening && closes.get(token.id);
        if (!close) continue;
        if (parent && (token.from > parent.from || close.to < parent.to)) return null;
        const current = { from: token.from, to: close.to, open: token.open, close: token.close, parent: null };
        if (parent) parent.parent = current;
        else inner = current;
        parent = current;
      }
      return inner;
    },
    toSource(pos, assoc = 1) {
      if (!Number.isFinite(pos)) return null;
      if (failedVisualAt != null && pos >= failedVisualAt) return null;
      const run = literal("visualStart", pos);
      if (run && pos > run.visualStart && pos < run.visualEnd) {
        const offset = pos - run.visualStart;
        if (run.boundaries && !run.boundaries.has(offset)) return null;
        const delta = run.sourceOffsets ? run.sourceOffsets[offset] : offset;
        return delta == null ? null : run.sourceStart + delta;
      }
      return choose(visualPoints, "visual", pos, assoc)?.source ?? null;
    },
    // Selection recovery only: exact edit mapping continues to reject cluster interiors.
    toVisualCaret(offset, assoc = 1) {
      const exact = this.toVisual(offset, assoc);
      if (exact != null) return exact;
      if (!Number.isInteger(offset) || failedSourceAt != null && offset >= failedSourceAt) return null;
      const run = literal("sourceStart", offset);
      if (!run || offset < run.sourceStart || offset > run.sourceEnd || !run.boundaries) return null;
      let delta = run.sourceOffsets ? run.sourceOffsets.indexOf(offset - run.sourceStart) : offset - run.sourceStart;
      if (delta < 0 && run.sourceOffsets) {
        const left = run.sourceOffsets.indexOf(offset - run.sourceStart - 1);
        if (left >= 0 && run.nativeSurrogates?.has(left + 1) && run.sourceOffsets[left + 1] == null &&
            run.sourceOffsets[left + 2] === offset - run.sourceStart + 1) delta = left + 1;
      }
      // Native escapes/entities remain protected. Only proven literal UTF-16
      // surrogate interiors can recover an intentionally absent offset.
      if (delta < 0 || run.boundaries.has(delta)) return null;
      const step = assoc < 0 ? -1 : 1;
      let boundary = delta;
      while (!run.boundaries.has(boundary)) {
        boundary += step;
        if (boundary < 0 || boundary > run.visualEnd - run.visualStart) return null;
      }
      const visual = run.visualStart + boundary;
      if (visual < run.visualStart || visual > run.visualEnd || failedVisualAt != null && visual >= failedVisualAt) return null;
      return visual;
    },
    toVisual(offset, assoc = 1) {
      if (!Number.isFinite(offset)) return null;
      if (failedSourceAt != null && offset >= failedSourceAt) return null;
      const run = literal("sourceStart", offset);
      if (run && offset >= run.sourceStart && offset <= run.sourceEnd) {
        if (run.sourceOffsets) {
          const boundary = run.sourceOffsets.indexOf(offset - run.sourceStart);
          return boundary >= 0 && (!run.boundaries || run.boundaries.has(boundary)) ? run.visualStart + boundary : null;
        }
        const delta = offset - run.sourceStart;
        return !run.boundaries || run.boundaries.has(delta) ? run.visualStart + delta : null;
      }
      return choose(sourcePoints, "source", offset, assoc)?.visual ?? null;
    },
  };
}

function graphemeBoundaries(value) {
  if (segmenter) {
    const result = [0];
    for (const part of segmenter.segment(value)) {
      const end = part.index + part.segment.length;
      if (end !== result[result.length - 1]) result.push(end);
    }
    if (result[result.length - 1] !== value.length) result.push(value.length);
    return result;
  }
  const result = [0];
  let offset = 0;
  for (const point of value) { offset += point.length; result.push(offset); }
  return result;
}

function inlineRange(block, raw, format) {
  const type = typeOf(block);
  const attrs = block.attrs;
  if (type === "paragraph" || type === "heading" && isBlankText(raw)) {
    const lead = attrs.leading ?? raw.match(/^\s*/)?.[0] ?? "";
    const trail = attrs.trailing ?? raw.match(/\s*$/)?.[0] ?? "";
    return [lead.length, Math.max(lead.length, raw.length - trail.length)];
  }
  if (type === "heading") {
    // The view shows the spaces at the ends of a title, so that words there can follow or go.
    const spaces = attrs.optional ? "" : /[ \t]*$/.exec(block.lastChild?.text || "")[0];
    const first = /^[ \t]*/.exec(block.firstChild?.text || "")[0].length;
    const withSpaces = at => raw.startsWith(spaces, at) ? at + spaces.length : at;
    if ((format === "markdown" || format === "quarto") && attrs.command === "setext") {
      const titleEnd = raw.search(/\r?\n/);
      const leading = attrs.leading || "";
      return titleEnd < leading.length ? null : [leading.length, titleEnd];
    }
    if (format === "latex") {
      const parsed = parseLatexHeading(raw, Boolean(attrs.bookLike));
      return parsed ? [parsed.titleStart, parsed.titleEnd] : null;
    }
    if (format === "typst") {
      const parsed = parseTypstHeading(raw);
      return !parsed ? null : parsed.call ? [parsed.titleStart, parsed.titleEnd] : [parsed.titleStart - first, withSpaces(parsed.titleEnd)];
    }
    const prefix = format === "org" ? /^\s*\*+[ \t]+/ : format === "typst" ? /^\s*=+[ \t]+/ : /^\s*#{1,6}[ \t]+/;
    const match = prefix.exec(raw);
    if (!match) return null;
    let end = raw.length;
    if (format === "markdown" || format === "quarto") end = withSpaces(raw.replace(/[ \t\r\n]+$/, "").length);
    if (format === "typst") end = raw.replace(/[ \t\r\n]+$/, "").length;
    if (format === "markdown" || format === "quarto") {
      const suffix = attrs.optional;
      if (suffix && raw.slice(0, end).endsWith(suffix)) end -= suffix.length;
      else {
        const closing = /[ \t]+#+[ \t]*$/.exec(raw.slice(match[0].length, end));
        if (closing) end = match[0].length + closing.index;
      }
    }
    return [Math.min(match[0].length - first, end), end];
  }
  return null;
}

function containerRange(block, raw, format) {
  const { bodyStart, bodyEnd, environment } = block.attrs;
  if (!Number.isInteger(bodyStart) || !Number.isInteger(bodyEnd) || bodyStart < 0 || bodyEnd < bodyStart || bodyEnd > raw.length) return null;
  if ((format === "quarto" && environment?.startsWith("quarto-")) ||
      (format === "markdown" && environment === "markdown-div") ||
      ((format === "markdown" || format === "quarto") && environment === "native-div")) {
    const bounds = nativeDivBodyBounds(raw.slice(bodyStart, bodyEnd));
    // The one paragraph of an empty div owns the whole blank body.
    return bounds.start >= bounds.end ? [bodyStart, bodyEnd] : [bodyStart + bounds.start, bodyStart + bounds.end];
  }
  return format === "latex" || format === "typst" ? [bodyStart, bodyEnd] : null;
}

function figureCaptionRange(raw, format) {
  if (format === "markdown" || format === "quarto") {
    const leading = raw.match(/^\s*/)?.[0].length || 0;
    const body = raw.slice(leading).replace(/[ \t\r\n]+$/, "");
    const match = /^!\[([^\]]*)\]\(([^\s)]+)(?:[ \t]+"[^"]*")?\)(?:\{[^{}]*\})?$/.exec(body);
    return match ? [leading + 2, leading + 2 + match[1].length] : null;
  }
  if (format === "latex") {
    const match = /\\caption(?:\[[^\]]*\])?\s*\{/.exec(raw);
    if (!match) return null;
    const start = match.index + match[0].lastIndexOf("{");
    const end = findBalanced(raw, start, "{", "}");
    if (end == null) return null;
    const label = /\\label\s*\{[^}]+\}$/.exec(raw.slice(start + 1, end - 1));
    return [start + 1, end - 1 - (label?.[0].length || 0)];
  }
  if (format === "typst") {
    const match = /caption:\s*\[/.exec(raw);
    if (!match) return null;
    const start = match.index + match[0].length - 1;
    const end = findBalanced(raw, start, "[", "]");
    return end == null ? null : [start + 1, end - 1];
  }
  return null;
}



function skipTrivia(source, cursor, format) {
  let at = cursor;
  while (at < source.length) {
    const whitespace = /^[\s]+/.exec(source.slice(at));
    if (whitespace) { at += whitespace[0].length; continue; }
    if (format === "latex" && source[at] === "%" && (at === 0 || source[at - 1] !== "\\")) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    if (format === "typst" && source.startsWith("//", at) && (at === 0 || source[at - 1] !== "\\")) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    if (format !== "latex" && source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      if (end >= 0) { at = end + 3; continue; }
    }
    break;
  }
  return at;
}

function locateSequential(source, cursor, raw, format) {
  if (typeof raw !== "string") return null;
  if (source.startsWith(raw, cursor)) return cursor;
  const at = skipTrivia(source, cursor, format);
  return source.startsWith(raw, at) ? at : null;
}

// The same sequential owner resolution serves JSON fields and live mapping.
function childSourceRange(source, cursor, node, end, format) {
  const raw = rawOf(node), from = locateSequential(source, cursor, raw, format);
  return from == null || from + raw.length > end ? null : [from, from + raw.length];
}
function tableEntries(table, raw, pmPos = null) {
  const entries = [];
  let rowPos = pmPos == null ? null : pmPos + 1;
  for (const [rowIndex, row] of childrenOf(table).entries()) {
    let cellPos = rowPos == null ? null : rowPos + 1;
    for (const [cellIndex, cell] of childrenOf(row).entries()) {
      const { sourceFrom: from, sourceTo: to } = cell.attrs, children = childrenOf(cell);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > raw.length ||
          children.length !== 1 || typeOf(children[0]) !== "paragraph") return null;
      entries.push({ cell, paragraph: children[0], paragraphPos: cellPos == null ? null : cellPos + 1, from, to, rowIndex, cellIndex });
      if (cellPos != null) cellPos += cell.nodeSize;
    }
    if (rowPos != null) rowPos += row.nodeSize;
  }
  const ordered = entries.slice().sort((a, b) => a.from - b.from || a.to - b.to);
  if (ordered.some((entry, index) => index && entry.from < ordered[index - 1].to)) return null;
  return { entries, ordered };
}

// Ordinals select owners; endpoint policies remain with each consumer.
function walkChildOwners(parent, source, start, end, format, visit, first = 0, ranges = null) {
  let cursor = start;
  for (const [index, child] of childrenOf(parent).entries()) {
    if (index < first || typeOf(parent) === "doc" && ["metadata_title", "metadata_field"].includes(typeOf(child))) continue;
    const raw = rawOf(child);
    const empty = typeOf(child) === "paragraph" && !childrenOf(child).length && raw == null;
    const range = empty ? [cursor, cursor] : ranges ? ranges[index] : childSourceRange(source, cursor, child, end, format);
    if (!range || range.length !== 2 || !range.every(Number.isInteger) || range[0] < cursor || range[1] < range[0] ||
        range[1] > end || !empty && source.slice(...range) !== raw) return null;
    if (visit(child, range[0], range[1], index, cursor, empty) === false) return null;
    cursor = range[1];
  }
  return cursor;
}

function walkProseOwners(node, source, start, end, format, emit, path = []) {
  const raw = source.slice(start, end), type = typeOf(node);
  if (type === "paragraph") {
    const range = inlineRange(node, raw, format);
    if (range) emit(node, start + range[0], start + range[1], path);
    return;
  }
  if (type === "table") {
    if (/^markdown-(?:html|simple|multiline|grid)-table$/.test(node.attrs.environment)) return;
    const table = tableEntries(node, raw);
    if (table) for (const { paragraph, from, to, rowIndex, cellIndex } of table.entries) {
      const attrs = paragraph.attrs || {};
      emit(paragraph, start + from + (attrs.leading || "").length,
        start + to - (attrs.trailing || "").length, [...path, rowIndex, cellIndex, 0]);
    }
    return;
  }
  if (!["doc", "container", "blockquote"].includes(type)) return;
  const ranges = node.attrs?.sourceRanges?.map(range => range?.map(at => start + at));
  const body = type === "container" && !ranges ? containerRange(node, raw, format) : [0, end - start];
  if (!body) return;
  const from = type === "doc" ? Math.min((node.attrs?.prefix || "").length, end) : start + body[0];
  walkChildOwners(node, source, from, start + body[1], format,
    (child, from, to, index) => walkProseOwners(child, source, from, to, format, emit, [...path, index]), 0, ranges);
}

/** Exact native prose owners and captured inline runs from parsed JSON. */
export function proseFields(doc, source, format) {
  const projection = projectComments(source, format), text = projection.text, fields = [];
  walkProseOwners(doc, text, 0, text.length, format, (node, from, to, path) => {
    const start = projection.toNative(from, 1), end = projection.toNative(to, -1);
    if (from >= to || !Number.isInteger(start) || !Number.isInteger(end) || start > end ||
        source.slice(start, end) !== text.slice(from, to)) return;
    const runs = [], content = node.content || [];
    let index = 0;
    const ok = walkInline(content, text, from, to, format, {
      hidden() {},
      atom() { index++; },
      text(value, visual, runStart, runEnd, offsets) {
        runs.push({ value, visual, start: start + runStart - from, end: start + runEnd - from,
          offsets, marks: content[index++].marks || [] });
      },
    });
    if (ok) fields.push({ node, from: start, to: end, path, runs, source });
  });
  return fields;
}

function createLiteralPositionMap(doc, source, format = doc.attrs?.format || "latex", onInline = null) {
  const visualPoints = [];
  const sourcePoints = [];
  const blocks = [];
  const textIntervals = [], wrapperTokens = [];
  let failedVisualAt = null;
  let failedSourceAt = null;
  const add = (visual, sourceOffset, association = 0, atom = false) => {
    visualPoints.push({ visual, source: sourceOffset, association, atom });
    sourcePoints.push({ source: sourceOffset, visual, association, atom });
  };
  const hidden = (visual, start, end) => {
    if (end < start) return;
    add(visual, start, -1);
    if (end !== start) add(visual, end, 1);
  };
  const sourceOnlyHidden = (visual, start, end) => {
    if (end < start) return;
    sourcePoints.push({ source: start, visual, association: -1 });
    if (end !== start) sourcePoints.push({ source: end, visual, association: 1 });
  };
  const emitText = (text, visual, start, end, offsets = null, beforeWrappers = start) => {
    hidden(visual, beforeWrappers, start);
    const boundaries = /[^\x20-\x7e]/.test(text) ? new Set(graphemeBoundaries(text)) : null;
    let nativeSurrogates = null;
    if (offsets && boundaries && /[\ud800-\udbff]/.test(text)) for (let index = 0; index + 2 < offsets.length; index++) {
      const from = offsets[index], to = offsets[index + 2];
      if (from == null || to !== from + 2 || offsets[index + 1] != null) continue;
      const high = source.charCodeAt(start + from), low = source.charCodeAt(start + from + 1);
      if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) (nativeSurrogates ??= new Set()).add(index + 1);
    }
    textIntervals.push({ visualStart: visual, visualEnd: visual + text.length, sourceStart: start, sourceEnd: end, boundaries,
      ...(offsets ? { sourceOffsets: offsets, nativeSurrogates } : {}) });
    hidden(visual + text.length, end, end);
  };
  const emitAtom = (from, to, start, end, suffixEnd = end) => {
    // The atom's own edges win over wrapper tokens at the same position.
    add(from, start, -1, true);
    sourceOnlyHidden(from, start, end);
    if (suffixEnd !== end) hidden(to, end, suffixEnd);
    add(to, suffixEnd, 1, true);
  };
  const mapInlineChildren = (parent, parentPos, start, end, metadataOffsets = null) => {
    const base = parentPos + 1;
    const ok = walkInline(parent, source, start, end, format, {
      hidden: (visual, from, to) => parent.childCount ? hidden(base + visual, from, to) : add(base + visual, from),
      text: (text, visual, from, to, offsets, before) => emitText(text, base + visual, from, to, offsets, before),
      atom: (from, to, start, end, suffixEnd) => emitAtom(base + from, base + to, start, end, suffixEnd),
      wrapper: (from, to, start, end, open, close) => {
        const id = wrapperTokens.length;
        wrapperTokens.push(
          { visual: base + from, from: start, to: start + open.length, open, close, opening: true, id },
          { visual: base + to, from: end - close.length, to: end, open, close, opening: false, id });
      },
    }, metadataOffsets);
    if (ok && !metadataOffsets) onInline?.(parent, source, start, end);
    return ok;
  };

  const mapQuoteList = (list, listPos, rawStart, raw, start = 0) => {
    let cursor = start, itemPos = listPos + 1;
    for (let index = 0; index < list.childCount; index++) {
      const item = list.child(index);
      const marker = item.attrs?.raw;
      const paragraph = item.firstChild;
      if (typeof marker !== "string" || !paragraph || paragraph.type.name !== "paragraph" ||
          !raw.startsWith(marker, cursor) || raw.slice(cursor + marker.length, cursor + marker.length + (paragraph.attrs.raw || "").length) !== (paragraph.attrs.raw || "")) return null;
      const paragraphPos = itemPos + 1;
      const textFrom = cursor + marker.length;
      const textTo = textFrom + (paragraph.attrs.raw || "").length;
      hidden(paragraphPos + 1, rawStart + cursor, rawStart + textFrom);
      if (!mapInlineChildren(paragraph, paragraphPos, rawStart + textFrom, rawStart + textTo)) return null;
      const ending = item.attrs?.trailing || "";
      if (!raw.startsWith(ending, textTo)) return null;
      hidden(paragraphPos + paragraph.nodeSize - 1, rawStart + textTo, rawStart + textTo + ending.length);
      cursor = textTo + ending.length;
      if (item.childCount > 1) {
        const nested = item.child(1);
        if (!["ordered_list", "bullet_list"].includes(nested.type.name)) return null;
        const nestedEnd = mapQuoteList(nested, paragraphPos + paragraph.nodeSize, rawStart, raw, cursor);
        if (nestedEnd == null || nestedEnd < cursor) return null;
        cursor = nestedEnd;
      }
      if (item.childCount > 2) return null;
      itemPos += item.nodeSize;
    }
    return cursor;
  };

  const mapBlockquote = (block, pmPos, rawStart, raw) => {
    let visual = pmPos + 1;
    const cursor = walkChildOwners(block, source, rawStart, rawStart + raw.length, format, (child, at, to, _index, before, empty) => {
      if (empty) return false;
      const childRaw = rawOf(child);
      if (at > before) hidden(visual, before, at);
      add(visual, at, -1);
      add(visual + child.nodeSize, to, 1);
      if (child.type.name === "blockquote") {
        if (!mapBlockquote(child, visual, at, childRaw)) return false;
      } else if (child.type.name === "paragraph") {
        const range = inlineRange(child, childRaw, format);
        if (!range) return false;
        sourceOnlyHidden(visual + 1, at, at + range[0]);
        if (!mapInlineChildren(child, visual, at + range[0], at + range[1])) return false;
        sourceOnlyHidden(visual + child.nodeSize - 1, at + range[1], to);
      } else if (child.type.name === "raw_block") sourceOnlyHidden(visual, at, to);
      else if (child.type.name === "ordered_list" || child.type.name === "bullet_list") {
        if (mapQuoteList(child, visual, at, childRaw) !== childRaw.length) return false;
      } else return false;
      visual += child.nodeSize;
    });
    if (cursor == null) return false;
    hidden(pmPos + block.nodeSize - 1, cursor, rawStart + raw.length);
    return true;
  };

  const mapRangedBlocks = (block, pmPos, rawStart, raw, ranges, mode) => {
    if (ranges.length !== block.childCount) return false;
    let visual = pmPos + 1, cursor = 0;
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index], child = block.child(index), childRaw = rawOf(child);
      const from = mode === "list" ? range?.from : range?.[0];
      const to = mode === "list" ? range?.to : range?.[1];
      if (!Number.isInteger(from) || !Number.isInteger(to) || to < from || raw.slice(from, to) !== childRaw) return false;
      if (mode === "layout" && (!Array.isArray(range) || range.length !== 2 ||
          !["paragraph", "heading", "table"].includes(child.type.name) || from < cursor || to > raw.length)) return false;
      if (mode === "list" && (from < cursor || to > raw.length || typeof childRaw !== "string")) return false;
      if (mode === "grid" && child.type.name !== "figure") return false;
      if (from > cursor) sourceOnlyHidden(visual, rawStart + cursor, rawStart + from);
      add(visual, rawStart + from, -1);
      add(visual + child.nodeSize, rawStart + to, 1);
      const ok = mapBlockContent(child, visual, rawStart + from, childRaw, rawStart + from, rawStart + to);
      if (!ok && !(mode === "list" && ["raw_block", "math_display"].includes(child.type.name))) return false;
      cursor = to;
      visual += child.nodeSize;
    }
    if (mode === "list" || cursor < raw.length) sourceOnlyHidden(visual, rawStart + cursor, rawStart + raw.length);
    return true;
  };
  const mapCaptionChildren = (block, pmPos, rawStart, raw, ranges, layout = false) => {
    if (ranges.length !== block.childCount) return false;
    let childPos = pmPos + 1, cursor = 0;
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index], child = block.child(index);
      const from = layout ? range?.[0] : range.from, to = layout ? range?.[1] : range.to;
      if (layout && (!Array.isArray(range) || !Number.isInteger(from) || !Number.isInteger(to) ||
          from < cursor || to < from || to > raw.length || child.type.name !== "paragraph")) return false;
      sourceOnlyHidden(childPos + 1, rawStart + cursor, rawStart + from);
      if (!mapInlineChildren(child, childPos, rawStart + from, rawStart + to)) return false;
      // Empty layout captions own their offset ahead of the following hidden source.
      if (layout && !child.childCount) sourcePoints.push({ source: rawStart + from, visual: childPos + 1, association: -2 });
      cursor = to;
      childPos += child.nodeSize;
    }
    sourceOnlyHidden(layout ? childPos : childPos - 1, rawStart + cursor, rawStart + raw.length);
    return true;
  };

  const mapBlockContent = (block, pmPos, rawStart, raw, start, end) => {
    const type = block.type.name;
    const attrs = block.attrs || {};
    if (type === "raw_block" && block.childCount) return format === "quarto" && mapQuartoCaptionAtom(block, pmPos, rawStart, raw);
    if (type === "blockquote") return mapBlockquote(block, pmPos, rawStart, raw);
    // A list made from a blank paragraph has no source before its first text.
    if (["bullet_list", "ordered_list"].includes(type) && isBlankText(raw)) return mapBlockContent(block.firstChild.firstChild, pmPos + 2, rawStart, raw, start, end);
    if (type === "paragraph" || type === "heading" && isBlankText(raw)) {
      const range = inlineRange(block, raw, format);
      if (!range || !mapInlineChildren(block, pmPos, rawStart + range[0], rawStart + range[1])) return false;
      // The caret's place in a blank paragraph wins over block boundaries at the same offset, but not over a neighbour's text.
      const at = rawStart + range[0];
      if (!block.childCount && isBlankText(raw) && isBlankText(source.slice(Math.max(0, at - 1), at)) &&
          (at === source.length - (doc.attrs?.suffix?.length || 0) || isBlankText(source.slice(at, at + 1)))) {
        for (const association of [-2, 2]) sourcePoints.push({ source: at, visual: pmPos + 1, association });
      }
      return true;
    }
    if (type === "heading") {
      const range = inlineRange(block, raw, format);
      if (!range) return false;
      const textVisualStart = pmPos + 1;
      sourceOnlyHidden(textVisualStart, rawStart, rawStart + range[0]);
      const ok = mapInlineChildren(block, pmPos, rawStart + range[0], rawStart + range[1]);
      const visibleEnd = pmPos + block.nodeSize - 1;
      sourceOnlyHidden(visibleEnd, rawStart + range[1], rawStart + raw.length);
      return ok;
    }
    if (type === "figure") {
      if (format === "latex" && attrs.figureLayout && Array.isArray(attrs.captionRanges)) {
        return mapCaptionChildren(block, pmPos, rawStart, raw, attrs.captionRanges, true);
      }
      const captions = format === "latex" && parseLatexSubfigureCaptions(raw);
      if (captions) return mapCaptionChildren(block, pmPos, rawStart, raw, captions);
      const range = figureCaptionRange(raw, format);
      if (!range || block.childCount === 0) return false;
      const caption = block.child(0);
      const captionPos = pmPos + 1;
      sourceOnlyHidden(captionPos + 1, rawStart, rawStart + range[0]);
      const ok = mapInlineChildren(caption, captionPos, rawStart + range[0], rawStart + range[1]);
      if (block.childCount > 1) {
        const noteRange = figureNoteRange(raw);
        if (!noteRange) return false;
        const note = block.child(1), notePos = captionPos + caption.nodeSize;
        sourceOnlyHidden(notePos + 1, rawStart + range[1], rawStart + noteRange.from);
        if (!mapInlineChildren(note, notePos, rawStart + noteRange.from, rawStart + noteRange.to)) return false;
        sourceOnlyHidden(pmPos + block.nodeSize - 1, rawStart + noteRange.to, rawStart + raw.length);
        return ok;
      }
      // An empty caption starts and ends at one offset, which must stay the caption's own caret position.
      if (range[0] === range[1]) sourcePoints.push({ source: rawStart + raw.length, visual: pmPos + block.nodeSize - 1, association: 1 });
      else sourceOnlyHidden(pmPos + block.nodeSize - 1, rawStart + range[1], rawStart + raw.length);
      return ok;
    }
    if (type === "container") {
      if ((format === "latex" || ((format === "markdown" || format === "quarto") && attrs.environment === "markdown-description-list")) && Array.isArray(attrs.sourceRanges)) {
        return mapRangedBlocks(block, pmPos, rawStart, raw, attrs.sourceRanges, "layout");
      }
      if (format === "typst" && attrs.environment?.startsWith("typst-list-") && Array.isArray(attrs.listRanges)) {
        return mapRangedBlocks(block, pmPos, rawStart, raw, attrs.listRanges, "list");
      }
      if (format === "typst" && attrs.environment === "typst-subfigures-grid" && Array.isArray(attrs.figureRanges)) {
        return mapRangedBlocks(block, pmPos, rawStart, raw, attrs.figureRanges.filter(Array.isArray), "grid");
      }
      if (format === "latex" && /^table\*?$/.test(attrs.environment || "")) {
        return mapLatexTableFloat(block, pmPos, rawStart, raw);
      }
      if (format === "latex" && attrs.environment === "ifthenelse" && raw.trimStart().startsWith("\\ifthenelse")) {
        if (block.childCount !== 2) return false;
        const left = block.child(0), right = block.child(1);
        const split = attrs.bodyStart + left.attrs.raw.length;
        const next = split + attrs.args.length;
        if (raw.slice(attrs.bodyStart, attrs.bodyEnd) !== left.attrs.raw + attrs.args + right.attrs.raw) return false;
        const leftPos = pmPos + 1, rightPos = leftPos + left.nodeSize;
        sourceOnlyHidden(leftPos, rawStart, rawStart + attrs.bodyStart);
        sourceOnlyHidden(rightPos, rawStart + split, rawStart + next);
        sourceOnlyHidden(rightPos + right.nodeSize, rawStart + attrs.bodyEnd, rawStart + raw.length);
        return mapBlockContent(left, leftPos, rawStart + attrs.bodyStart, left.attrs.raw, rawStart + attrs.bodyStart, rawStart + split)
          && mapBlockContent(right, rightPos, rawStart + next, right.attrs.raw, rawStart + next, rawStart + attrs.bodyEnd);
      }
      if (format === "latex" && attrs.environment === "letter") {
        const range = containerRange(block, raw, format);
        const recipient = block.childCount ? block.child(0) : null;
        if (!range || !recipient || recipient.type.name !== "paragraph" ||
            !Number.isInteger(attrs.recipientFrom) || !Number.isInteger(attrs.recipientTo) || attrs.recipientTo < attrs.recipientFrom || attrs.recipientTo > attrs.bodyStart) return false;
        const recipientPos = pmPos + 1;
        sourceOnlyHidden(recipientPos + 1, rawStart, rawStart + attrs.recipientFrom);
        const from = rawStart + attrs.recipientFrom + recipient.attrs.leading.length;
        const to = rawStart + attrs.recipientTo - recipient.attrs.trailing.length;
        if (!mapInlineChildren(recipient, recipientPos, from, to)) return false;
        const bodyPos = pmPos + recipient.nodeSize;
        sourceOnlyHidden(bodyPos + 1, rawStart + attrs.recipientTo, rawStart + range[0]);
        const ok = mapBlockChildren(block, bodyPos, rawStart + range[0], rawStart + range[1], 1);
        sourceOnlyHidden(pmPos + block.nodeSize - 1, rawStart + range[1], rawStart + raw.length);
        return ok;
      }
      if (format === "latex" && (attrs.environment === "frame" || attrs.frameTitle)) {
        const range = containerRange(block, raw, format);
        if (!range) return false;
        let childIndex = 0;
        let bodyParentPos = pmPos;
        if (attrs.frameTitle) {
          const titleChild = block.child(0);
          if (!titleChild || titleChild.type.name !== "heading" || titleChild.attrs.command !== "frame-title" ||
              !Number.isInteger(attrs.titleFrom) || !Number.isInteger(attrs.titleTo) || attrs.titleFrom < 0 || attrs.titleTo < attrs.titleFrom || attrs.titleTo > attrs.bodyStart) return false;
          const titlePos = pmPos + 1;
          const titleFrom = rawStart + attrs.titleFrom;
          const titleTo = rawStart + attrs.titleTo;
          sourceOnlyHidden(titlePos + 1, rawStart, titleFrom);
          if (!mapInlineChildren(titleChild, titlePos, titleFrom, titleTo)) return false;
          sourceOnlyHidden(titlePos + titleChild.nodeSize - 1, titleTo, rawStart + attrs.bodyStart);
          bodyParentPos = pmPos + titleChild.nodeSize;
          childIndex = 1;
        }
        const ok = mapBlockChildren(block, bodyParentPos, rawStart + range[0], rawStart + range[1], childIndex);
        sourceOnlyHidden(pmPos + block.nodeSize - 1, rawStart + range[1], rawStart + raw.length);
        return ok;
      }
      if (format === "quarto" && attrs.environment?.startsWith("callout-")) {
        const callout = parseQuartoCallout(raw);
        if (!callout) return false;
        let childIndex = 0;
        let visual = pmPos + 1;
        const titleChild = block.childCount && block.child(0).type.name === "heading" && block.child(0).attrs.command === "quarto-callout-title"
          ? block.child(0)
          : null;
        if (titleChild) {
          const titleRange = callout.title || callout.bodyTitle;
          if (!titleRange) return false;
          const titlePos = visual;
          const titleFrom = rawStart + titleRange.from;
          const titleTo = rawStart + titleRange.to;
          hidden(titlePos + 1, rawStart, titleFrom);
          if (!mapInlineChildren(titleChild, titlePos, titleFrom, titleTo)) return false;
          const titleEndVisual = titlePos + titleChild.nodeSize - 1;
          const hiddenEnd = callout.bodyTitle ? rawStart + callout.bodyTitle.lineEnd : rawStart + callout.bodyStart;
          hidden(titleEndVisual, titleTo, hiddenEnd);
          visual += titleChild.nodeSize;
          childIndex = 1;
        }
        const bodyStart = rawStart + (callout.bodyTitle ? callout.bodyTitle.lineEnd : callout.bodyStart);
        const bodyEnd = rawStart + callout.bodyEnd;
        if (!titleChild) sourceOnlyHidden(visual, rawStart, bodyStart);
        const ok = mapBlockChildren(block, visual - 1, bodyStart, bodyEnd, childIndex);
        sourceOnlyHidden(pmPos + block.nodeSize - 1, bodyEnd, rawStart + raw.length);
        return ok;
      }
      const range = containerRange(block, raw, format);
      if (!range) return false;
      const contentPos = pmPos + 1;
      sourceOnlyHidden(contentPos, rawStart, rawStart + range[0]);
      const ok = mapBlockChildren(block, pmPos, rawStart + range[0], rawStart + range[1]);
      sourceOnlyHidden(pmPos + block.nodeSize - 1, rawStart + range[1], rawStart + raw.length);
      return ok;
    }
    if (type === "ordered_list" || type === "bullet_list") return mapList(block, pmPos, rawStart, raw);
    if (type === "table") return mapTable(block, pmPos, rawStart, raw);
    if (type === "quarto_cell") return mapQuartoCell(block, pmPos, rawStart, raw);
    return false;
  };

  const mapBlockChildren = (parent, parentPos, start, end, first = 0) => {
    let visual = parentPos + 1;
    const cursor = walkChildOwners(parent, source, start, end, format, (child, at, to, _index, before, empty) => {
      if (empty) add(visual + 1, at, 0);
      else {
        if (at > before) hidden(visual, before, at);
        add(visual, at, -1);
        add(visual + child.nodeSize, to, 1);
        if (!mapBlockContent(child, visual, at, rawOf(child), at, to) &&
            child.type.name !== "raw_block" && child.type.name !== "math_display") return false;
      }
      visual += child.nodeSize;
    }, first);
    if (cursor == null) return false;
    if (cursor <= end) sourceOnlyHidden(visual, cursor, end);
    return true;
  };

  // Nested Markdown items: each row hides its marker, maps its inline text to
  // the row end, hides the line ending, then recurses into the child list.
  const mapNestedItems = (list, listPos, tree, base) => {
    if (list.childCount !== tree.items.length) return false;
    let itemPos = listPos + 1;
    for (let i = 0; i < tree.items.length; i++) {
      const item = tree.items[i];
      const listItem = list.child(i);
      const paragraph = listItem.firstChild;
      const nested = item.child ? listItem.child(1) : null;
      if (!paragraph || paragraph.type.name !== "paragraph" || listItem.childCount !== (nested ? 2 : 1)) return false;
      if (nested && !["ordered_list", "bullet_list"].includes(nested.type.name)) return false;
      hidden(itemPos + 2, base + item.start, base + item.textStart);
      if (!mapInlineChildren(paragraph, itemPos + 1, base + item.textStart, base + item.textEnd)) return false;
      const paragraphEnd = itemPos + 1 + paragraph.nodeSize;
      hidden(paragraphEnd - 1, base + item.textEnd, base + item.lineEnd);
      if (nested && !mapNestedItems(nested, paragraphEnd, item.child, base)) return false;
      itemPos += listItem.nodeSize;
    }
    return true;
  };
  const mapNestedList = (list, pmPos, rawStart, raw) => {
    const lead = raw.match(/^\s*/)?.[0] || "";
    const outerTrailing = listTrail(raw, true);
    // listTrail leaves spaces before each row's line ending in the body, so
    // nested text mapping and nested-list parsing see the same editable range.
    const bodyEnd = raw.length - outerTrailing.length;
    const body = raw.slice(lead.length, bodyEnd);
    const tree = parseNestedListTree(body);
    if (!tree) return false;
    hidden(pmPos + 1, rawStart, rawStart + lead.length);
    if (!mapNestedItems(list, pmPos, tree, rawStart + lead.length)) return false;
    hidden(pmPos + list.nodeSize - 1, rawStart + lead.length + body.length, rawStart + raw.length);
    return true;
  };

  const mapListWithTable = (list, pmPos, rawStart, raw) => {
    const lead = raw.match(/^\s*/)?.[0] || "";
    const trailing = listTrail(raw);
    const sourceEnd = rawStart + raw.length - trailing.length;
    let sourceCursor = rawStart + lead.length;
    let itemPos = pmPos + 1;
    hidden(pmPos + 1, rawStart, sourceCursor);
    for (let index = 0; index < list.childCount; index++) {
      const item = list.child(index);
      if (item.childCount < 2 || item.child(0).type.name !== "paragraph" || item.child(1).type.name !== "table") return false;
      const marker = item.attrs.raw;
      if (typeof marker !== "string" || !marker) return false;
      const markerAt = locateSequential(source, sourceCursor, marker, format);
      if (markerAt == null || markerAt + marker.length > sourceEnd) return false;
      const paragraph = item.child(0);
      const paragraphRaw = rawOf(paragraph);
      if (typeof paragraphRaw !== "string") return false;
      const textStart = markerAt + marker.length;
      const textEnd = textStart + paragraphRaw.length;
      if (textEnd > sourceEnd || !mapInlineChildren(paragraph, itemPos + 1, textStart, textEnd)) return false;
      let visual = itemPos + 1 + paragraph.nodeSize;
      let cursor = textEnd;
      for (let childIndex = 1; childIndex < item.childCount; childIndex++) {
        const child = item.child(childIndex);
        const childRaw = rawOf(child);
        const at = cursor + item.attrs.blockSeparator.length;
        if (!childRaw || !source.startsWith(childRaw, at)) return false;
        if (at == null || at + childRaw.length > sourceEnd) return false;
        hidden(visual, cursor, at);
        add(visual, at, -1);
        add(visual + child.nodeSize, at + childRaw.length, 1);
        if (!mapBlockContent(child, visual, at, childRaw, at, at + childRaw.length)) return false;
        cursor = at + childRaw.length;
        visual += child.nodeSize;
      }
      sourceCursor = cursor;
      itemPos += item.nodeSize;
      if (index + 1 < list.childCount) {
        const nextMarker = list.child(index + 1).attrs.raw;
        const nextAt = locateSequential(source, sourceCursor, nextMarker, format);
        if (nextAt == null || nextAt > sourceEnd) return false;
        hidden(itemPos - 1, sourceCursor, nextAt);
        sourceCursor = nextAt;
      }
    }
    hidden(pmPos + list.nodeSize - 1, sourceCursor, sourceEnd);
    hidden(pmPos + list.nodeSize - 1, sourceEnd, rawStart + raw.length);
    return true;
  };

  const mapList = (list, pmPos, rawStart, raw) => {
    // Live ProseMirror nodes: content is a Fragment, so test children by index.
    const nested = Array.from({ length: list.childCount }, (_, i) => list.child(i)).some(item => item.childCount > 1);
    const hasTableContinuation = Array.from({ length: list.childCount }, (_, i) => list.child(i)).some(item => item.childCount > 1 && item.child(1)?.type.name === "table");
    if ((format === "markdown" || format === "quarto") && hasTableContinuation) return mapListWithTable(list, pmPos, rawStart, raw);
    if ((format === "markdown" || format === "quarto") && nested) return mapNestedList(list, pmPos, rawStart, raw);
    const latex = format === "latex";
    let sourceCursor = 0;
    let itemPos = pmPos + 1;
    if (latex) {
      const parts = latexListParts(raw);
      if (!parts || parts.items.length !== list.childCount) return false;
      for (let i = 0; i < parts.items.length; i++) {
        const item = parts.items[i];
        const itemNode = list.child(i);
        if (item.label != null) {
          const label = itemNode.firstChild;
          if (!label || label.type.name !== "paragraph" || label.attrs.raw !== item.label) return false;
          const labelPos = itemPos + 1;
          hidden(labelPos + 1, rawStart + sourceCursor, rawStart + item.labelFrom);
          if (!mapInlineChildren(label, labelPos, rawStart + item.labelFrom, rawStart + item.labelTo)) return false;
          const bodyVisual = labelPos + label.nodeSize;
          hidden(bodyVisual, rawStart + item.labelTo, rawStart + item.contentStart);
          if (!mapBlockChildren(itemNode, bodyVisual - 1, rawStart + item.contentStart, rawStart + item.end, 1)) return false;
        } else {
          hidden(itemPos + 2, rawStart + sourceCursor, rawStart + item.contentStart);
          if (!mapBlockChildren(itemNode, itemPos, rawStart + item.contentStart, rawStart + item.end)) return false;
        }
        sourceCursor = item.end;
        itemPos += itemNode.nodeSize;
      }
      hidden(itemPos, rawStart + sourceCursor, rawStart + raw.length);
      return true;
    }
    const rows = raw.split(/(?<=\n)/);
    let i = 0;
    for (const row of rows) {
      if (!row.trim()) {
        const paragraphPos = itemPos + 1;
        if (i < list.childCount) hidden(paragraphPos + 1, rawStart + sourceCursor, rawStart + sourceCursor + row.length);
        sourceCursor += row.length;
        continue;
      }
      if (i >= list.childCount) return false;
      const marker = list.child(i).attrs.raw || /^\s*(?:[-+*]|\d+[.)])[ \t]+/.exec(row)?.[0];
      if (!marker || !raw.startsWith(marker, sourceCursor)) return false;
      const paragraph = list.child(i).firstChild;
      const paragraphPos = itemPos + 1;
      hidden(paragraphPos + 1, rawStart + sourceCursor, rawStart + sourceCursor + marker.length);
      const lineEnd = sourceCursor + row.replace(/[\r\n]+$/, "").length - (list.child(i).attrs.trailing || "").length;
      if (!mapInlineChildren(paragraph, paragraphPos, rawStart + sourceCursor + marker.length, rawStart + lineEnd)) return false;
      const nativeLineEnd = sourceCursor + row.replace(/[\r\n]+$/, "").length;
      if (nativeLineEnd > lineEnd) hidden(paragraphPos + paragraph.nodeSize - 1, rawStart + lineEnd, rawStart + nativeLineEnd);
      sourceCursor += row.length;
      itemPos += list.child(i).nodeSize;
      i++;
    }
    if (i !== list.childCount) return false;
    hidden(pmPos + list.nodeSize - 1, rawStart + sourceCursor, rawStart + raw.length);
    return true;
  };

  const mapTable = (table, pmPos, rawStart, raw) => {
    const tableEntriesResult = tableEntries(table, raw, pmPos);
    if (!tableEntriesResult) return false;
    let sourceCursor = 0;
    for (const { paragraph, paragraphPos, from, to } of tableEntriesResult.ordered) {
      if (from < sourceCursor) return false;
      const leading = paragraph.attrs.leading || "", trailing = paragraph.attrs.trailing || "";
      // Cell delimiters map inward without extending an inline atom’s native range.
      sourceOnlyHidden(paragraphPos + 1, rawStart + sourceCursor, rawStart + from + leading.length);
      if (!mapInlineChildren(paragraph, paragraphPos, rawStart + from + leading.length,
        rawStart + to - trailing.length, table.attrs.environment === "markdown-html-table" ? htmlTextSourceOffsets : null)) return false;
      sourceOnlyHidden(paragraphPos + paragraph.nodeSize - 1, rawStart + to - trailing.length, rawStart + to);
      sourceCursor = to;
    }
    hidden(pmPos + table.nodeSize - 1, rawStart + sourceCursor, rawStart + raw.length);
    return true;
  };

  const mapLatexTableFloat = (container, pmPos, rawStart, raw) => {
    const range = containerRange(container, raw, "latex");
    if (!range) return false;
    let sourceCursor = rawStart + range[0];
    const sourceEnd = rawStart + range[1];
    let visual = pmPos + 1;
    sourceOnlyHidden(visual, rawStart, sourceCursor);
    const skipLayout = at => {
      while (at < sourceEnd) {
        const whitespace = /^[\t \r\n]*/.exec(source.slice(at, sourceEnd))[0].length;
        at += whitespace;
        const syntax = /^\\(?:label\s*\{[^{}]*\}|centering\b|small\b|footnotesize\b|scriptsize\b)/.exec(source.slice(at, sourceEnd));
        if (!syntax) break;
        at += syntax[0].length;
      }
      return at;
    };
    for (let index = 0; index < container.childCount; index++) {
      const child = container.child(index);
      const childRaw = rawOf(child);
      if (typeof childRaw !== "string" || !childRaw) return false;
      const at = skipLayout(sourceCursor);
      if (at + childRaw.length > sourceEnd || !source.startsWith(childRaw, at)) return false;
      hidden(visual, sourceCursor, at);
      add(visual, at, -1);
      const ok = mapBlockContent(child, visual, at, childRaw, at, at + childRaw.length);
      if (!ok && child.type.name !== "raw_block" && child.type.name !== "math_display") return false;
      sourceCursor = at + childRaw.length;
      visual += child.nodeSize;
    }
    const trailing = skipLayout(sourceCursor);
    if (source.slice(trailing, sourceEnd).trim()) return false;
    hidden(visual, sourceCursor, sourceEnd);
    sourceOnlyHidden(pmPos + container.nodeSize - 1, sourceEnd, rawStart + raw.length);
    return true;
  };

  const mapQuartoCell = (cell, pmPos, rawStart, raw) => {
    if (cell.childCount) return mapQuartoCaptionAtom(cell, pmPos, rawStart, raw);
    add(pmPos, rawStart, -1);
    add(pmPos + cell.nodeSize, rawStart + raw.length, 1);
    const bodyStart = cell.attrs.bodyFrom, bodyEnd = cell.attrs.bodyTo;
    if (Number.isInteger(bodyStart) && Number.isInteger(bodyEnd)) {
      sourceOnlyHidden(pmPos, rawStart + bodyStart, rawStart + bodyEnd);
      sourceOnlyHidden(pmPos, rawStart, rawStart + bodyStart);
      sourceOnlyHidden(pmPos + cell.nodeSize, rawStart + bodyEnd, rawStart + raw.length);
    }
    return true;
  };

  const mapQuartoCaptionAtom = (block, pmPos, rawStart, raw) => {
    const fields = block.type.name === "quarto_cell" ? quartoVisibleTextFields(raw) :
      (quartoCaption(raw) ? [quartoCaption(raw)] : []);
    if (fields.length !== block.childCount) return false;
    add(pmPos, rawStart, -1);
    add(pmPos + block.nodeSize, rawStart + raw.length, 1);
    let visual = pmPos + 1, cursor = 0;
    for (let index = 0; index < fields.length; index++) {
      const field = fields[index], paragraph = block.child(index);
      if (paragraph.type.name !== "paragraph" || paragraph.childCount > 1 ||
          paragraph.childCount === 1 && (!paragraph.firstChild.isText || paragraph.firstChild.marks.length) ||
          paragraph.textContent !== field.value || !field.offsets && raw.slice(field.from, field.to) !== field.value) return false;
      if (field.from > cursor) sourceOnlyHidden(visual, rawStart + cursor, rawStart + field.from);
      const ok = mapInlineChildren(paragraph, visual, rawStart + field.from, rawStart + field.to, field.offsets);
      if (!ok) return false;
      cursor = field.to;
      visual += paragraph.nodeSize;
    }
    sourceOnlyHidden(visual, rawStart + cursor, rawStart + raw.length);
    return true;
  };

  const metadataField = metadataFieldsFor(source, format);
  const docPrefix = doc.attrs?.prefix || "";
  let sourceCursor = Math.min(docPrefix.length, source.length);
  let pmPos = 0;
  sourceOnlyHidden(0, 0, sourceCursor);
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i);
    if (block.type.name === "metadata_title" || block.type.name === "metadata_field") {
      const info = metadataField(block.type.name, block.attrs);
      const end = pmPos + sizeOf(block);
      let ok = false;
      if (info && info.value === block.attrs.originalValue && (info.offsets || source.slice(info.from, info.to) === info.value)) {
        add(pmPos, info.fieldFrom, -1);
        add(end, info.fieldTo, 1);
        sourceOnlyHidden(pmPos + 1, info.fieldFrom, info.from);
        ok = mapInlineChildren(block, pmPos, info.from, info.to, info.offsets);
        sourceOnlyHidden(end - 1, info.to, info.fieldTo);
      }
      blocks.push({ from: pmPos, to: end, start: info?.fieldFrom ?? null, end: info?.fieldTo ?? null, node: block });
      if (!ok) { failedVisualAt ??= pmPos; failedSourceAt ??= info?.from ?? sourceCursor; }
      pmPos = end;
      continue;
    }
    const raw = rawOf(block);
    const at = locateSequential(source, sourceCursor, raw, format);
    if (at == null) {
      blocks.push({ from: pmPos, to: pmPos + sizeOf(block), start: null, end: null, node: block });
      failedVisualAt ??= pmPos;
      failedSourceAt ??= sourceCursor;
      pmPos += sizeOf(block);
      sourceCursor = source.length;
      continue;
    }
    const start = sourceCursor;
    const end = at + raw.length;
    if (at > sourceCursor) sourceOnlyHidden(pmPos, sourceCursor, at);
    const visualLengthBefore = visualPoints.length;
    const sourceLengthBefore = sourcePoints.length;
    const intervalLengthBefore = textIntervals.length, wrapperLengthBefore = wrapperTokens.length;
    add(pmPos, at, -1);
    add(pmPos + block.nodeSize, end, 1);
    const ok = mapBlockContent(block, pmPos, at, raw, at, end);
    if (!ok && block.type.name !== "raw_block" && block.type.name !== "math_display") {
      visualPoints.length = visualLengthBefore;
      sourcePoints.length = sourceLengthBefore;
      textIntervals.length = intervalLengthBefore;
      wrapperTokens.length = wrapperLengthBefore;
      blocks.push({ from: pmPos, to: pmPos + sizeOf(block), start: null, end: null, node: block });
      // The exact outer slice still locates the next sibling.
      sourceCursor = end;
    } else blocks.push({ from: pmPos, to: pmPos + sizeOf(block), start, end, node: block });
    if (failedVisualAt == null) sourceCursor = end;
    pmPos += sizeOf(block);
  }
  const suffixLength = doc.attrs?.suffix?.length || 0;
  const bodyEnd = Math.max(sourceCursor, source.length - suffixLength);
  if (bodyEnd > sourceCursor) sourceOnlyHidden(pmPos, sourceCursor, bodyEnd);
  sourceOnlyHidden(pmPos, bodyEnd, source.length);
  if (blocks.length && blocks[blocks.length - 1].end != null && bodyEnd > blocks[blocks.length - 1].end) blocks[blocks.length - 1].end = bodyEnd;

  const data = { format, visualPoints, sourcePoints, textIntervals, wrapperTokens, blocks, failedVisualAt, failedSourceAt, sorted: false };
  const positionMap = makePositionMap(data);
  positionMapInternals.set(positionMap, data);
  return positionMap;
}

export function createPositionMap(doc, source, format = doc.attrs?.format || "latex", onInline = null) {
  const nativeSource = source;
  const projection = projectComments(nativeSource, format);
  if (!projection || typeof projection.text !== "string" ||
      typeof projection.toNative !== "function" || typeof projection.toProjected !== "function") {
    return createLiteralPositionMap(doc, nativeSource, format, onInline);
  }
  const spans = Array.isArray(projection.spans) ? projection.spans : [];
  if (!spans.length) return createLiteralPositionMap(doc, nativeSource, format, onInline);
  const projectedMap = createLiteralPositionMap(doc, projection.text, format, onInline);
  return wrapProjectedMap(projectedMap, projection);
}

function wrapProjectedMap(projectedMap, projection) {
  const spans = projection.spans;
  const blocks = shiftedArray(projectedMap.blocks, block => {
    if (!block) return block;
    const projectedStart = block.start;
    const projectedEnd = block.end;
    const start = Number.isInteger(projectedStart) ? projection.toNative(projectedStart, 1) : null;
    const end = Number.isInteger(projectedEnd) ? projection.toNative(projectedEnd, -1) : null;
    const safeRange = Number.isInteger(start) && Number.isInteger(end) && start <= end;
    return {
      ...block,
      projectedStart,
      projectedEnd,
      start: safeRange ? start : null,
      end: safeRange ? end : null,
    };
  });
  const wrapped = {
    blocks,
    spans,
    wrapperEdges(pos) {
      return projectedMap.wrapperEdges(pos).flatMap(edge => {
        const from = projection.toNative(edge.from, 1), to = projection.toNative(edge.to, -1);
        return Number.isInteger(from) && Number.isInteger(to) &&
          projection.source.slice(from, to) === (edge.opening ? edge.open : edge.close) ? [{ ...edge, from, to }] : [];
      });
    },
    wrapperAt(from, to) {
      const native = wrapper => {
        if (!wrapper) return null;
        const start = projection.toNative(wrapper.from, 1), end = projection.toNative(wrapper.to, -1);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) return null;
        return { ...wrapper, from: start, to: end, parent: native(wrapper.parent) };
      };
      return native(projectedMap.wrapperAt(from, to));
    },
    toSource(pos, assoc = 1) {
      const projectedOffset = projectedMap.toSource(pos, assoc);
      if (!Number.isInteger(projectedOffset)) return null;
      const nativeOffset = projection.toNative(projectedOffset, assoc);
      return Number.isInteger(nativeOffset) ? nativeOffset : null;
    },
    toVisualCaret(nativeOffset, assoc = 1) {
      if (!Number.isInteger(nativeOffset)) return null;
      const projectedOffset = projection.toProjected(nativeOffset);
      if (!Number.isInteger(projectedOffset)) return null;
      return projectedMap.toVisualCaret(projectedOffset, assoc);
    },
    toVisual(nativeOffset, assoc = 1) {
      if (!Number.isInteger(nativeOffset)) return null;
      const projectedOffset = projection.toProjected(nativeOffset);
      if (!Number.isInteger(projectedOffset)) return null;
      return projectedMap.toVisual(projectedOffset, assoc);
    },
  };
  projectedMapInternals.set(wrapped, { projectedMap, projection });
  return wrapped;
}

const plainAlphabet = /^(?:[A-Za-z0-9 ,.!?:]|(?<=[A-Za-z0-9])-(?=[A-Za-z0-9]))+$/;
export const safePlainText = value => plainAlphabet.test(value) && !/(?:https?|ftp):|www\./i.test(value);
const asciiWord = /^[A-Za-z0-9]+$/;
const wordChar = value => value != null && /[A-Za-z0-9]/.test(value);

function pendingHyphenAt(value) {
  const matches = [...value.matchAll(/(?<=[A-Za-z0-9])-(?=[ \t]+[A-Za-z0-9])/g)];
  if (matches.length !== 1) return null;
  const at = matches[0].index;
  return safePlainText(value.slice(0, at) + value.slice(at + 1)) ? at : null;
}

export function safePlainEdit(oldText, nextText, change, from, to) {
  const pendingAt = safePlainText(oldText) ? null : pendingHyphenAt(oldText);
  if ((!safePlainText(oldText) && pendingAt == null) || typeof change?.expected !== "string" || typeof change.insert !== "string" ||
      from <= 0 || to < from || to > oldText.length || oldText.slice(from, to) !== change.expected ||
      oldText.slice(0, from) + change.insert + oldText.slice(to) !== nextText ||
      (!change.expected && !change.insert)) return false;
  if (pendingAt != null && !(change.expected === "" && asciiWord.test(change.insert) && from === pendingAt + 1)) return false;

  const expectedWord = !change.expected || asciiWord.test(change.expected);
  const insertedWord = !change.insert || asciiWord.test(change.insert);
  if (safePlainText(nextText) && expectedWord && insertedWord) {
    if (!change.expected) return true;
    const before = oldText[from - 1], after = oldText[to];
    if (!wordChar(before) && !wordChar(after)) return false;
    let wordStart = from, wordEnd = to;
    while (wordStart > 0 && wordChar(oldText[wordStart - 1])) wordStart--;
    while (wordEnd < oldText.length && wordChar(oldText[wordEnd])) wordEnd++;
    return wordStart !== wordEnd && asciiWord.test(oldText.slice(wordStart, wordEnd)) &&
      from >= wordStart && to <= wordEnd;
  }

  // A single sentence comma/period after an ASCII word cannot create an
  // ordinal, decimal, URL, ellipsis or Typst field access when followed by a
  // space or the paragraph end. Keep every other punctuation edit conservative.
  if (!change.expected && /^[,.]$/.test(change.insert) && /[A-Za-z]/.test(oldText[from - 1] || "") &&
      (to === oldText.length || oldText[to] === " ")) {
    let start = from;
    while (start > 0 && /[A-Za-z]/.test(oldText[start - 1])) start--;
    if (change.insert === "." && !oldText.slice(0, start).trim() && /^(?:[A-Za-z]|[ivxlcdm]+)$/i.test(oldText.slice(start, from))) return false;
    return (start === 0 || oldText[start - 1] === " ") && safePlainText(nextText);
  }

  if (!change.expected && change.insert === " ") {
    const left = oldText.slice(0, from).trim();
    const right = oldText.slice(to).trim();
    return safePlainText(nextText) && left.length > 0 && right.length > 0;
  }

  if (!change.expected && change.insert === "-") {
    const suffix = oldText.slice(to);
    return wordChar(oldText[from - 1]) && /^[ \t]/.test(suffix) &&
      wordChar(suffix.trimStart()[0]) && safePlainText(oldText.slice(0, from) + oldText.slice(to));
  }
  return false;
}

/** Prove one unchanged literal bold/italic wrapper and an interior letter insertion. */
export function styledWordEdit(oldParagraph, nextParagraph, change, sourceStart, format) {
  if (!["latex", "typst", "markdown", "quarto"].includes(format) ||
      oldParagraph?.type.name !== "paragraph" || nextParagraph?.type !== oldParagraph.type ||
      oldParagraph.childCount !== nextParagraph.childCount || change.expected !== "" ||
      change.from !== change.to || !/^[A-Za-z]+$/.test(change.insert)) return null;
  let raw = String(oldParagraph.attrs.leading || ""), visible = 0, found = null;
  for (let index = 0; index < oldParagraph.childCount; index++) {
    const old = oldParagraph.child(index), next = nextParagraph.child(index);
    if (!old.isText || !next.isText || old.marks.length > 1 ||
        old.marks.length !== next.marks.length || old.marks.some((mark, i) => !mark.eq(next.marks[i])) ||
        !safePlainText(old.text) || !safePlainText(next.text)) return null;
    const mark = old.marks[0];
    let open = "", close = "";
    if (mark) {
      if (!["strong", "em"].includes(mark.type.name)) return null;
      // Use only delimiters proven by the parser, never inferred spelling.
      open = mark.attrs.sourceOpen;
      close = mark.attrs.sourceClose;
      const valid = format === "latex" ? /^(?:\\textbf|\\emph|\\textit)\{$/.test(open) && close === "}"
        : format === "typst" ? ["*", "_"].includes(open) && close === open
          : ["*", "_", "**", "__"].includes(open) && close === open;
      if (!valid) return null;
    }
    const start = sourceStart + raw.length + open.length;
    const local = change.from - start;
    if (old.text !== next.text) {
      if (found || !mark || local <= 0 || local >= old.text.length ||
          !/[A-Za-z]/.test(old.text[local - 1]) || !/[A-Za-z ]/.test(old.text[local]) ||
          old.text.slice(0, local) + change.insert + old.text.slice(local) !== next.text) return null;
      found = { oldText: old.text, nextText: next.text, sourceTextStart: start, visualOffset: visible };
    }
    raw += open + old.text + close;
    visible += old.nodeSize;
  }
  raw += String(oldParagraph.attrs.trailing || "");
  return found && raw === oldParagraph.attrs.raw ? found : null;
}

function plainParagraphText(paragraph) {
  if (paragraph?.type?.name !== "paragraph" || paragraph.childCount !== 1) return null;
  const child = paragraph.child(0);
  if (!isText(child) || child.marks?.length || !/^[\x20-\x7e]+$/.test(child.text)) return null;
  return child.text;
}

/**
 * Advance a literal source map after a verified plain edit or an interior
 * word insertion in a bold or italic run. All other structures and mappings conservatively return null.
 */
export function advancePlainMap(baseMap, blockIndex, newParagraph, change, nextSource = null) {
  const projected = projectedMapInternals.get(baseMap);
  if (projected) {
    if (!change || !Number.isInteger(blockIndex) || blockIndex < 0) return null;
    const entry = baseMap.blocks[blockIndex];
    if (!entry || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) ||
        projected.projection.spans.some(span => span.from <= entry.end && span.to >= entry.start)) return null;
    // Prove the literal edit with the inner map before advancing projection
    // coordinates. This also excludes leading/trailing whitespace changes.
    const at = projected.projection.toProjected(change.from);
    const projectedChange = { ...change, from: at, to: projected.projection.toProjected(change.to) };
    const advanced = advancePlainMap(projected.projectedMap, blockIndex, newParagraph, projectedChange);
    if (!advanced) return null;
    const projection = advanceCommentProjection(projected.projection, change, nextSource);
    return projection ? wrapProjectedMap(advanced, projection) : null;
  }

  const state = baseMap && positionMapInternals.get(baseMap);
  if (!state || baseMap.spans?.length || state.failedVisualAt != null || state.failedSourceAt != null ||
      !Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= state.blocks.length ||
      !change || !Number.isInteger(change.from) || !Number.isInteger(change.to) ||
      change.to < change.from || typeof change.expected !== "string" || typeof change.insert !== "string") return null;
  const entry = state.blocks[blockIndex];
  const oldParagraph = entry?.node;
  let marked = false;
  oldParagraph?.forEach(child => { if (child.marks.length) marked = true; });
  const styled = marked ? styledWordEdit(oldParagraph, newParagraph, change, entry?.start, state.format) : null;
  const oldText = styled?.oldText ?? plainParagraphText(oldParagraph);
  const nextText = styled?.nextText ?? plainParagraphText(newParagraph);
  if (!entry || entry.start == null || entry.end == null || entry.node.type.name !== "paragraph" ||
      oldText == null || nextText == null) return null;
  const attrs = oldParagraph.attrs || {};
  const nextAttrs = newParagraph.attrs || {};
  const leading = String(attrs.leading || ""), trailing = String(attrs.trailing || "");
  const raw = attrs.raw;
  if (typeof raw !== "string" || (!styled && raw !== leading + oldText + trailing) ||
      String(nextAttrs.leading || "") !== leading || String(nextAttrs.trailing || "") !== trailing ||
      nextAttrs.raw !== (styled ? raw.slice(0, change.from - entry.start) + change.insert + raw.slice(change.to - entry.start) : leading + nextText + trailing) || entry.end - entry.start !== raw.length) return null;

  const sourceTextStart = styled?.sourceTextStart ?? entry.start + leading.length;
  const localFrom = change.from - sourceTextStart;
  const localTo = change.to - sourceTextStart;
  if (!styled && !safePlainEdit(oldText, nextText, change, localFrom, localTo)) return null;

  const visualStart = entry.from + 1 + (styled?.visualOffset || 0);
  let intervalLow = 0, intervalHigh = state.textIntervals.length;
  while (intervalLow < intervalHigh) {
    const middle = (intervalLow + intervalHigh) >>> 1;
    if (state.textIntervals[middle].visualStart < visualStart) intervalLow = middle + 1;
    else intervalHigh = middle;
  }
  const intervalIndex = intervalLow;
  const matchingInterval = state.textIntervals[intervalIndex];
  if (!matchingInterval || matchingInterval.visualStart !== visualStart || matchingInterval.visualEnd !== (styled ? visualStart + oldText.length : entry.to - 1) ||
      matchingInterval.sourceStart !== sourceTextStart || matchingInterval.sourceEnd !== sourceTextStart + oldText.length) return null;
  const interval = state.textIntervals[intervalIndex];
  const visualDelta = nextText.length - oldText.length;
  const sourceDelta = change.insert.length - change.expected.length;
  if (visualDelta !== sourceDelta) return null;
  const oldVisualEnd = interval.visualEnd, oldSourceEnd = interval.sourceEnd;
  // Repeated edits within one plain paragraph share the same immutable backing
  // arrays. Keep one cumulative suffix shift instead of copying every map entry
  // after each keystroke. A different edited block materializes the view once,
  // bounding the representation to a single shift and preventing chains.
  const reusable = state.lazySuffix?.blockIndex === blockIndex && state.lazySuffix.intervalIndex === intervalIndex;
  const base = reusable ? state.lazySuffix.base : state.lazySuffix ? {
    visualPoints: Array.from(state.visualPoints), sourcePoints: Array.from(state.sourcePoints),
    textIntervals: Array.from(state.textIntervals), wrapperTokens: Array.from(state.wrapperTokens), blocks: Array.from(state.blocks),
  } : {
    visualPoints: state.visualPoints, sourcePoints: state.sourcePoints,
    textIntervals: state.textIntervals, wrapperTokens: state.wrapperTokens, blocks: state.blocks,
  };
  const previous = reusable ? state.lazySuffix : null;
  const totalVisual = (previous?.visualDelta ?? 0) + visualDelta;
  const totalSource = (previous?.sourceDelta ?? 0) + sourceDelta;
  const visualThreshold = previous?.visualThreshold ?? oldVisualEnd;
  const sourceThreshold = previous?.sourceThreshold ?? oldSourceEnd;
  const suffix = {
    base, blockIndex, intervalIndex, visualThreshold, sourceThreshold,
    visualDelta: totalVisual, sourceDelta: totalSource,
  };
  const visualPoints = shiftedArray(base.visualPoints, point =>
    point && point.visual >= visualThreshold && point.source >= sourceThreshold
      ? { ...point, visual: point.visual + totalVisual, source: point.source + totalSource } : point);
  const sourcePoints = shiftedArray(base.sourcePoints, point =>
    point && point.visual >= visualThreshold && point.source >= sourceThreshold
      ? { ...point, visual: point.visual + totalVisual, source: point.source + totalSource } : point);
  const textIntervals = shiftedArray(base.textIntervals, (item, index) => {
    if (!item) return item;
    if (index === intervalIndex) return { ...item, visualEnd: item.visualEnd + totalVisual, sourceEnd: item.sourceEnd + totalSource, boundaries: null };
    if (item.visualStart >= visualThreshold && item.sourceStart >= sourceThreshold) return {
      ...item, visualStart: item.visualStart + totalVisual, visualEnd: item.visualEnd + totalVisual,
      sourceStart: item.sourceStart + totalSource, sourceEnd: item.sourceEnd + totalSource,
    };
    return item;
  });
  const wrapperTokens = shiftedArray(base.wrapperTokens, item => ({ ...item,
    visual: item.visual >= visualThreshold ? item.visual + totalVisual : item.visual,
    from: item.from >= sourceThreshold ? item.from + totalSource : item.from,
    to: item.to >= sourceThreshold ? item.to + totalSource : item.to,
  }));
  const blocks = shiftedArray(base.blocks, (block, index) => {
    if (!block) return block;
    if (index === blockIndex) return { ...block, to: block.to + totalVisual, end: block.end + totalSource, node: newParagraph };
    if (index > blockIndex) return {
      ...block, from: block.from + totalVisual, to: block.to + totalVisual,
      start: block.start == null ? null : block.start + totalSource,
      end: block.end == null ? null : block.end + totalSource,
    };
    return block;
  });
  const nextData = {
    format: state.format, visualPoints, sourcePoints, textIntervals, wrapperTokens, blocks,
    failedVisualAt: null, failedSourceAt: null, sorted: true, lazySuffix: suffix,
  };
  const nextMap = makePositionMap(nextData);
  positionMapInternals.set(nextMap, nextData);
  return nextMap;
}
