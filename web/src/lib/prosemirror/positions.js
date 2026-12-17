import { textWrappers, sameTextWrapper } from "./wrappers.js";
import { figureNoteRange, parseLatexSubfigureCaptions } from "./latex-figure.js";
import { markdownMetadataFields, quartoMetadata } from "./quarto-metadata.js";
import { typstFrontmatter } from "./typst-frontmatter.js";
import { htmlTextSourceOffsets } from "./markdown-html-table.js";
import { balancedGroupEnd as findBalanced } from "./inline-scanner.js";
import { projectComments, advanceCommentProjection } from "./comments.js";
import { latexEnvironment, latexListParts } from "./advanced.js";
import { parseQuartoCallout } from "./callouts.js";
import { parseLatexHeading, parseTypstHeading } from "./headings.js";
import { findMetadataTitle, metadataPrefix } from "./metadata-title.js";
import { findLatexMetadataFields } from "./latex-metadata.js";
import { listTrail, parseNestedListTree } from "./markdown-lists.js";
import { isBlankText, markdownTextSourceOffsets } from "./native.js";
import { quartoCaption, quartoVisibleTextFields } from "./quarto-caption.js";
import { nativeDivBodyBounds } from "./markdown-native-div.js";
// Position translation between the ProseMirror document and its original
// native source. The parser-owned raw slices are consumed in order; text is
// never located by searching for a matching word.

const rawOf = node => node.attrs?.raw ?? (node.type?.name === "raw_block" ? node.attrs?.value : null);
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
  const { visualPoints, sourcePoints, textIntervals, blocks, failedVisualAt, failedSourceAt } = data;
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
    visualPoints.sort((a, b) => a.visual - b.visual || a.association - b.association);
    sourcePoints.sort((a, b) => a.source - b.source || a.association - b.association);
  }
  return {
    blocks,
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
  const type = block.type.name;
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
  if ((format === "quarto" && block.attrs.environment?.startsWith("quarto-")) ||
      (format === "markdown" && block.attrs.environment === "markdown-div") ||
      ((format === "markdown" || format === "quarto") && block.attrs.environment === "native-div")) {
    const bodyStart = block.attrs.bodyStart;
    const bodyEnd = block.attrs.bodyEnd;
    if (!Number.isInteger(bodyStart) || !Number.isInteger(bodyEnd) || bodyStart < 0 || bodyEnd < bodyStart || bodyEnd > raw.length) return null;
    const bounds = nativeDivBodyBounds(raw.slice(bodyStart, bodyEnd));
    // The one paragraph of an empty div owns the whole blank body.
    if (bounds.start >= bounds.end) return [bodyStart, bodyEnd];
    return [bodyStart + bounds.start, bodyStart + bounds.end];
  }
  if (format === "latex") {
    const env = block.attrs.environment;
    if (env === "cventry") {
      const bodyStart = block.attrs.bodyStart, bodyEnd = block.attrs.bodyEnd;
      return Number.isInteger(bodyStart) && Number.isInteger(bodyEnd) && bodyStart >= 0 && bodyEnd >= bodyStart && bodyEnd <= raw.length
        ? [bodyStart, bodyEnd] : null;
    }
    const leading = raw.match(/^\s*/)?.[0].length || 0;
    const range = latexEnvironment(raw, leading);
    if (!range || range.environment !== env || raw.slice(range.end).trim()) return null;
    if (env === "frame" || block.attrs.frameTitle || env === "letter" || ["tcolorbox", "mdframed", "fullwidth"].includes(env)) {
      const bodyStart = block.attrs.bodyStart, bodyEnd = block.attrs.bodyEnd;
      return Number.isInteger(bodyStart) && Number.isInteger(bodyEnd) && bodyStart >= range.openEnd && bodyEnd === range.closeStart && bodyStart <= bodyEnd
        ? [bodyStart, bodyEnd] : null;
    }
    let at = range.openEnd;
    if (raw[at] === "[") { const end = findBalanced(raw, at, "[", "]"); if (end == null) return null; at = end; }
    const labelPrefix = /^(?:\s*\\label\s*\{[^{}]*\})+/.exec(raw.slice(at, range.closeStart));
    if (labelPrefix) at += labelPrefix[0].length;
    return [at, range.closeStart];
  }
  if (format === "typst") {
    if (Number.isInteger(block.attrs.bodyStart) && Number.isInteger(block.attrs.bodyEnd) &&
        block.attrs.bodyStart >= 0 && block.attrs.bodyEnd >= block.attrs.bodyStart && block.attrs.bodyEnd <= raw.length) {
      return [block.attrs.bodyStart, block.attrs.bodyEnd];
    }
    const openCall = /^\s*#([A-Za-z_][\w-]*)\b/.exec(raw);
    if (!openCall) return null;
    let start = openCall[0].length;
    while (/[ \t\r\n]/.test(raw[start] || "")) start++;
    if (raw[start] === "(") { const end = findBalanced(raw, start, "(", ")"); if (end == null) return null; start = end; }
    while (/[ \t\r\n]/.test(raw[start] || "")) start++;
    if (start < 0) return null;
    if (raw[start] !== "[") return null;
    const firstEnd = findBalanced(raw, start, "[", "]");
    if (firstEnd == null) return null;
    if (openCall[1] === "block") return [start + 1, firstEnd - 1];
    start = firstEnd;
    while (/[ \t\r\n]/.test(raw[start] || "")) start++;
    if (raw[start] !== "[") return null;
    const bodyEnd = findBalanced(raw, start, "[", "]");
    return bodyEnd == null ? null : [start + 1, bodyEnd - 1];
  }
  return null;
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

function createLiteralPositionMap(doc, source, format = doc.attrs?.format || "latex", ownership = null) {
  const visualPoints = [];
  const sourcePoints = [];
  const blocks = [];
  const textIntervals = [];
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
  const atomSource = item => {
    const attrs = item.attrs;
    if (attrs.raw != null) return attrs.raw;
    if (item.type.name === "raw_inline") return attrs.value;
    if (item.type.name === "math_inline") return `$${attrs.value}$`;
    if (item.type.name === "citation") return format === "latex" ? `\\cite{${attrs.value}}` : `@${attrs.value}`;
    return null;
  };
  // Consume only complete, literal parser partitions. Unsupported decoding keeps
  // the established mapper, including its format-specific escape handling.
  const mapOwnedInline = (parent, parentPos, start, end) => {
    const owner = ownership?.nodes.get(parent);
    if (!owner || owner.sourceLength !== end - start || owner.visualLength !== parent.content.size) return false;
    let native = 0, visual = 0;
    for (const run of owner.runs) {
      const { sourceFrom, sourceTo, visualFrom, visualTo, kind } = run;
      if (![sourceFrom, sourceTo, visualFrom, visualTo].every(Number.isSafeInteger) ||
          sourceFrom !== native || visualFrom !== visual || sourceTo < sourceFrom || visualTo < visualFrom ||
          sourceTo > owner.sourceLength || visualTo > owner.visualLength) return false;
      if (kind === "hidden") {
        if (visualTo !== visualFrom) return false;
      } else if (kind === "text") {
        if (sourceTo - sourceFrom !== visualTo - visualFrom || visualTo === visualFrom) return false;
        let literal = true;
        parent.nodesBetween(visualFrom, visualTo, node => { if (!isText(node)) literal = false; });
        if (!literal || parent.textBetween(visualFrom, visualTo) !== source.slice(start + sourceFrom, start + sourceTo)) return false;
      } else if (kind === "atom") {
        const child = parent.nodeAt(visualFrom);
        if (!child?.isInline || isText(child) || child.nodeSize !== visualTo - visualFrom ||
            atomSource(child) !== source.slice(start + sourceFrom, start + sourceTo)) return false;
      } else return false;
      native = sourceTo;
      visual = visualTo;
    }
    if (native !== owner.sourceLength || visual !== owner.visualLength) return false;
    for (const run of owner.runs) {
      const from = parentPos + 1 + run.visualFrom, to = parentPos + 1 + run.visualTo;
      const sourceFrom = start + run.sourceFrom, sourceTo = start + run.sourceTo;
      if (run.kind === "hidden") hidden(from, sourceFrom, sourceTo);
      else if (run.kind === "atom") {
        add(from, sourceFrom, -1, true);
        sourceOnlyHidden(from, sourceFrom, sourceTo);
        add(to, sourceTo, 1, true);
      } else {
        const text = parent.textBetween(run.visualFrom, run.visualTo);
        hidden(from, sourceFrom, sourceFrom);
        textIntervals.push({ visualStart: from, visualEnd: to, sourceStart: sourceFrom, sourceEnd: sourceTo,
          boundaries: /[^\x20-\x7e]/.test(text) ? new Set(graphemeBoundaries(text)) : null });
        hidden(to, sourceTo, sourceTo);
      }
    }
    if (!parent.childCount) add(parentPos + 1, start);
    ownership.count++;
    return true;
  };
  const mapInlineChildren = (parent, parentPos, start, end, metadataOffsets = null) => {
    if (!metadataOffsets && mapOwnedInline(parent, parentPos, start, end)) return true;
    let visual = parentPos + 1;
    let sourceCursor = start;
    let active = [];
    const hiddenToken = (atVisual, token) => {
      if (!token || !source.startsWith(token, sourceCursor)) return false;
      hidden(atVisual, sourceCursor, sourceCursor + token.length);
      sourceCursor += token.length;
      return true;
    };
    const transition = (desired, atVisual) => {
      let common = 0;
      while (common < active.length && common < desired.length && sameTextWrapper(active[common], desired[common])) common++;
      for (let i = active.length - 1; i >= common; i--) if (!hiddenToken(atVisual, active[i].close)) return false;
      active = active.slice(0, common);
      for (let i = common; i < desired.length; i++) {
        if (!hiddenToken(atVisual, desired[i].open)) return false;
        active.push(desired[i]);
      }
      return true;
    };
    for (let index = 0; index < parent.childCount; index++) {
      const child = parent.child(index);
      if (isText(child)) {
        const beforeWrappers = sourceCursor;
        if (!transition(textWrappers(child, format), visual)) return false;
        const matchedDirectly = !metadataOffsets && source.startsWith(child.text, sourceCursor) &&
          !((format === "markdown" || format === "quarto") && child.text.includes("\\"));
        const mappedText = matchedDirectly
          ? { end: sourceCursor + child.text.length, offsets: null }
          : typeof metadataOffsets === "function"
            ? metadataOffsets(source, child.text, sourceCursor)
          : metadataOffsets && metadataOffsets.length === child.text.length + 1
            ? { end: sourceCursor + metadataOffsets.at(-1), offsets: metadataOffsets }
          : format === "markdown" || format === "quarto"
            ? markdownTextSourceOffsets(source, child.text, sourceCursor,
              textWrappers(child, format).some(wrapper => wrapper.open === "~" || wrapper.open === "^"), true)
            : null;
        if (!mappedText) return false;
        const textStart = sourceCursor;
        hidden(visual, beforeWrappers, textStart);
        const boundaries = /[^\x20-\x7e]/.test(child.text) ? new Set(graphemeBoundaries(child.text)) : null;
        let nativeSurrogates = null;
        if (mappedText.offsets && boundaries && /[\ud800-\udbff]/.test(child.text)) for (let index = 0; index + 2 < mappedText.offsets.length; index++) {
          const from = mappedText.offsets[index], to = mappedText.offsets[index + 2];
          if (from == null || to !== from + 2 || mappedText.offsets[index + 1] != null) continue;
          const high = source.charCodeAt(textStart + from), low = source.charCodeAt(textStart + from + 1);
          if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) (nativeSurrogates ??= new Set()).add(index + 1);
        }
        textIntervals.push({ visualStart: visual, visualEnd: visual + child.text.length, sourceStart: textStart, sourceEnd: mappedText.end, boundaries,
          ...(mappedText.offsets ? { sourceOffsets: mappedText.offsets, nativeSurrogates } : {}) });
        sourceCursor = mappedText.end;
        hidden(visual + child.text.length, sourceCursor, sourceCursor);
      } else if (child.isInline) {
        if (!transition(textWrappers(child, format), visual)) return false;
        const raw = atomSource(child);
        if (raw == null || !source.startsWith(raw, sourceCursor)) return false;
        // The atom's own edges win over the wrapper tokens that share its visual position.
        add(visual, sourceCursor, -1, true);
        sourceOnlyHidden(visual, sourceCursor, sourceCursor + raw.length);
        sourceCursor += raw.length;
        if (format === "typst" && child.type.name === "raw_inline" &&
            /^#[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(child.attrs?.value || "") && source[sourceCursor] === ";") {
          hidden(visual + child.nodeSize, sourceCursor, sourceCursor + 1);
          sourceCursor++;
        } else if (format === "typst" && child.type.name === "citation" && child.attrs?.raw?.startsWith("@") &&
            source[sourceCursor] === "\\" && /[\p{L}\p{N}_]/u.test(source[sourceCursor + 1] || "")) {
          hidden(visual + child.nodeSize, sourceCursor, sourceCursor + 1);
          sourceCursor++;
        }
        add(visual + child.nodeSize, sourceCursor, 1, true);
      } else return false;
      visual += child.nodeSize;
    }
    if (!transition([], visual)) return false;
    if (sourceCursor !== end) return false;
    if (!parent.childCount) add(visual, sourceCursor);
    return true;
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
    let sourceCursor = rawStart;
    for (let index = 0; index < block.childCount; index++) {
      const child = block.child(index);
      const childRaw = rawOf(child);
      if (typeof childRaw !== "string") return false;
      const at = locateSequential(source, sourceCursor, childRaw, format);
      if (at == null || at + childRaw.length > rawStart + raw.length) return false;
      if (at > sourceCursor) hidden(visual, sourceCursor, at);
      add(visual, at, -1);
      add(visual + child.nodeSize, at + childRaw.length, 1);
      if (child.type.name === "blockquote") {
        if (!mapBlockquote(child, visual, at, childRaw)) return false;
      } else if (child.type.name === "paragraph") {
        const range = inlineRange(child, childRaw, format);
        if (!range) return false;
        // The prose edge owns the caret, so typing there stays inside the quote marker.
        sourceOnlyHidden(visual + 1, at, at + range[0]);
        if (!mapInlineChildren(child, visual, at + range[0], at + range[1])) return false;
        sourceOnlyHidden(visual + child.nodeSize - 1, at + range[1], at + childRaw.length);
      } else if (child.type.name === "raw_block") {
        sourceOnlyHidden(visual, at, at + childRaw.length);
      } else if (child.type.name === "ordered_list" || child.type.name === "bullet_list") {
        const consumed = mapQuoteList(child, visual, at, childRaw);
        if (consumed !== childRaw.length) return false;
      } else return false;
      sourceCursor = at + childRaw.length;
      visual += child.nodeSize;
    }
    hidden(pmPos + block.nodeSize - 1, sourceCursor, rawStart + raw.length);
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
        if (attrs.captionRanges.length !== block.childCount) return false;
        let childPos = pmPos + 1, cursor = 0;
        for (let index = 0; index < attrs.captionRanges.length; index++) {
          const range = attrs.captionRanges[index], child = block.child(index);
          if (!Array.isArray(range) || !Number.isInteger(range[0]) || !Number.isInteger(range[1]) || range[0] < cursor || range[1] < range[0] || range[1] > raw.length || child.type.name !== "paragraph") return false;
          sourceOnlyHidden(childPos + 1, rawStart + cursor, rawStart + range[0]);
          if (!mapInlineChildren(child, childPos, rawStart + range[0], rawStart + range[1])) return false;
          // An empty caption owns its offset ahead of the hidden source that follows it.
          if (!child.childCount) sourcePoints.push({ source: rawStart + range[0], visual: childPos + 1, association: -2 });
          cursor = range[1];
          childPos += child.nodeSize;
        }
        sourceOnlyHidden(pmPos + block.nodeSize - 1, rawStart + cursor, rawStart + raw.length);
        return true;
      }
      const captions = format === "latex" && parseLatexSubfigureCaptions(raw);
      if (captions) {
        if (captions.length !== block.childCount) return false;
        let childPos = pmPos + 1, cursor = rawStart;
        for (let i = 0; i < captions.length; i++) {
          const { from, to } = captions[i];
          const paragraph = block.child(i);
          sourceOnlyHidden(childPos + 1, cursor, rawStart + from);
          if (!mapInlineChildren(paragraph, childPos, rawStart + from, rawStart + to)) return false;
          cursor = rawStart + to;
          childPos += paragraph.nodeSize;
        }
        sourceOnlyHidden(childPos - 1, cursor, rawStart + raw.length);
        return true;
      }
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
        if (attrs.sourceRanges.length !== block.childCount) return false;
        let visual = pmPos + 1, sourceCursor = 0;
        for (let index = 0; index < attrs.sourceRanges.length; index++) {
          const range = attrs.sourceRanges[index], child = block.child(index);
          if (!["paragraph", "heading", "table"].includes(child.type.name) || !Array.isArray(range) || range.length !== 2 ||
              !Number.isInteger(range[0]) || !Number.isInteger(range[1]) || range[0] < sourceCursor ||
              range[1] < range[0] || range[1] > raw.length || raw.slice(range[0], range[1]) !== rawOf(child)) return false;
          if (range[0] > sourceCursor) sourceOnlyHidden(visual, rawStart + sourceCursor, rawStart + range[0]);
          add(visual, rawStart + range[0], -1);
          add(visual + child.nodeSize, rawStart + range[1], 1);
          if (!mapBlockContent(child, visual, rawStart + range[0], rawOf(child), rawStart + range[0], rawStart + range[1])) return false;
          sourceCursor = range[1];
          visual += child.nodeSize;
        }
        if (sourceCursor < raw.length) sourceOnlyHidden(visual, rawStart + sourceCursor, rawStart + raw.length);
        return true;
      }
      if (format === "typst" && attrs.environment?.startsWith("typst-list-") && Array.isArray(attrs.listRanges)) {
        if (attrs.listRanges.length !== block.childCount) return false;
        let visual = pmPos + 1, cursor = 0;
        for (let index = 0; index < attrs.listRanges.length; index++) {
          const range = attrs.listRanges[index], child = block.child(index);
          if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < cursor || range.to < range.from || range.to > raw.length) return false;
          const childRaw = rawOf(child);
          if (typeof childRaw !== "string" || raw.slice(range.from, range.to) !== childRaw) return false;
          if (range.from > cursor) sourceOnlyHidden(visual, rawStart + cursor, rawStart + range.from);
          add(visual, rawStart + range.from, -1);
          add(visual + child.nodeSize, rawStart + range.to, 1);
          const ok = mapBlockContent(child, visual, rawStart + range.from, childRaw, rawStart + range.from, rawStart + range.to);
          if (!ok && child.type.name !== "raw_block" && child.type.name !== "math_display") return false;
          cursor = range.to;
          visual += child.nodeSize;
        }
        sourceOnlyHidden(visual, rawStart + cursor, rawStart + raw.length);
        return true;
      }
      if (format === "typst" && attrs.environment === "typst-subfigures-grid" && Array.isArray(attrs.figureRanges)) {
        const ranges = attrs.figureRanges.filter(Array.isArray);
        if (ranges.length !== block.childCount) return false;
        let visual = pmPos + 1, sourceCursor = 0;
        for (let index = 0; index < ranges.length; index++) {
          const [from, to] = ranges[index], child = block.child(index), childRaw = rawOf(child);
          if (child.type.name !== "figure" || !Number.isInteger(from) || !Number.isInteger(to) || to < from ||
              raw.slice(from, to) !== childRaw) return false;
          if (from > sourceCursor) sourceOnlyHidden(visual, rawStart + sourceCursor, rawStart + from);
          add(visual, rawStart + from, -1);
          add(visual + child.nodeSize, rawStart + to, 1);
          if (!mapBlockContent(child, visual, rawStart + from, childRaw, rawStart + from, rawStart + to)) return false;
          sourceCursor = to;
          visual += child.nodeSize;
        }
        if (sourceCursor < raw.length) sourceOnlyHidden(visual, rawStart + sourceCursor, rawStart + raw.length);
        return true;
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
    let sourceCursor = start;
    for (let i = first; i < parent.childCount; i++) {
      const child = parent.child(i);
      const raw = rawOf(child);
      if (child.type.name === "paragraph" && child.childCount === 0 && raw == null) {
        add(visual + 1, sourceCursor, 0);
        visual += child.nodeSize;
        continue;
      }
      const at = locateSequential(source, sourceCursor, raw, format);
      if (at == null || at + raw.length > end) return false;
      if (at > sourceCursor) hidden(visual, sourceCursor, at);
      add(visual, at, -1);
      add(visual + child.nodeSize, at + raw.length, 1);
      const ok = mapBlockContent(child, visual, at, raw, at, at + raw.length);
      if (!ok && child.type.name !== "raw_block" && child.type.name !== "math_display") return false;
      sourceCursor = at + raw.length;
      visual += child.nodeSize;
    }
    if (sourceCursor <= end) sourceOnlyHidden(visual, sourceCursor, end);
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
    const entries = [];
    let rowPos = pmPos + 1;
    for (let rowIndex = 0; rowIndex < table.childCount; rowIndex++) {
      const row = table.child(rowIndex);
      let cellPos = rowPos + 1;
      for (let cellIndex = 0; cellIndex < row.childCount; cellIndex++) {
        const cell = row.child(cellIndex);
        const from = cell.attrs.sourceFrom, to = cell.attrs.sourceTo;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > raw.length || cell.childCount !== 1) return false;
        const paragraph = cell.child(0);
        if (paragraph.type.name !== "paragraph") return false;
        const paragraphPos = cellPos + 1;
        entries.push({ cell, paragraph, paragraphPos, from, to });
        cellPos += cell.nodeSize;
      }
      rowPos += row.nodeSize;
    }
    let sourceCursor = 0;
    for (const { paragraph, paragraphPos, from, to } of entries.sort((a, b) => a.from - b.from || a.to - b.to)) {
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

  let fields;
  const docPrefix = doc.attrs?.prefix || "";
  let sourceCursor = Math.min(docPrefix.length, source.length);
  let pmPos = 0;
  sourceOnlyHidden(0, 0, sourceCursor);
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i);
    if (block.type.name === "metadata_title" || block.type.name === "metadata_field") {
      const prefix = metadataPrefix(source, format);
      const info = block.type.name === "metadata_title" ? findMetadataTitle(prefix, format)
        : (fields ??= format === "latex" ? findLatexMetadataFields(prefix) : format === "quarto" ? quartoMetadata(prefix) : format === "markdown" ? markdownMetadataFields(prefix) : typstFrontmatter(prefix))[block.attrs.fieldIndex];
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
    const intervalLengthBefore = textIntervals.length;
    add(pmPos, at, -1);
    add(pmPos + block.nodeSize, end, 1);
    const ok = mapBlockContent(block, pmPos, at, raw, at, end);
    if (!ok && block.type.name !== "raw_block" && block.type.name !== "math_display") {
      visualPoints.length = visualLengthBefore;
      sourcePoints.length = sourceLengthBefore;
      textIntervals.length = intervalLengthBefore;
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

  const data = { format, visualPoints, sourcePoints, textIntervals, blocks, failedVisualAt, failedSourceAt, sorted: false };
  const positionMap = makePositionMap(data);
  positionMapInternals.set(positionMap, data);
  return positionMap;
}

/** Experimental parser-provenance consumer; ordinary callers retain the legacy map. */
export function createOwnedPositionMap(json, doc, source, format, ownershipOf) {
  const ownership = { nodes: new WeakMap(), count: 0 };
  const pair = (native, node) => {
    if (!native || native.type !== node.type.name) return;
    if (node.isTextblock) {
      const owner = ownershipOf(native);
      if (owner) ownership.nodes.set(node, owner);
      return;
    }
    if (native.content?.length === node.childCount) {
      for (let index = 0; index < node.childCount; index++) pair(native.content[index], node.child(index));
    }
  };
  pair(json, doc);
  const map = positionMapWithOwnership(doc, source, format, ownership);
  map.ownedCount = ownership.count;
  return map;
}

export function createPositionMap(doc, source, format = doc.attrs?.format || "latex") {
  return positionMapWithOwnership(doc, source, format);
}

function positionMapWithOwnership(doc, source, format, ownership = null) {
  const nativeSource = source;
  const projection = projectComments(nativeSource, format);
  if (!projection || typeof projection.text !== "string" ||
      typeof projection.toNative !== "function" || typeof projection.toProjected !== "function") {
    return createLiteralPositionMap(doc, nativeSource, format, ownership);
  }
  const spans = Array.isArray(projection.spans) ? projection.spans : [];
  if (!spans.length) return createLiteralPositionMap(doc, nativeSource, format, ownership);
  const projectedMap = createLiteralPositionMap(doc, projection.text, format, ownership);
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
    textIntervals: Array.from(state.textIntervals), blocks: Array.from(state.blocks),
  } : {
    visualPoints: state.visualPoints, sourcePoints: state.sourcePoints,
    textIntervals: state.textIntervals, blocks: state.blocks,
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
    format: state.format, visualPoints, sourcePoints, textIntervals, blocks,
    failedVisualAt: null, failedSourceAt: null, sorted: true, lazySuffix: suffix,
  };
  const nextMap = makePositionMap(nextData);
  positionMapInternals.set(nextMap, nextData);
  return nextMap;
}
