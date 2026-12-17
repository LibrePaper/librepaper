import { rememberInlineOwnership } from "./block-ownership.js";
import { inlineSize, shiftOwnership, recordOwnership } from "./ownership.js";
import { parseMarkdownHtmlTable } from "./markdown-html-table.js";
import { normalizeReferenceLabel, parseLinkAt, parseReferenceDefinition, parseReferenceLinkAt } from "./links.js";
import { ATOM_PLACE, decodeMarkdownInline, fingerprint, joinBlocks, markdownTextSourceOffsets, restoreParagraphStart } from "./native.js";
import { calloutNode, isQuartoCalloutOpening, serializeQuartoCallout } from "./callouts.js";
import { parseTable, serializeTable } from "./tables.js";
import { parseQuartoCell, renderQuartoCell } from "./cells.js";
import { parseMarkdownDiv, parseQuartoDiv, serializeMarkdownDiv, serializeQuartoDiv, isQuartoDivOpening } from "./quarto-structures.js";
import { parseQuartoListTable } from "./quarto-list-table.js";
import { isSingleDivBlock, nativeDivEnd, parseNativeDiv, serializeNativeDiv } from "./markdown-native-div.js";
import { quartoCaption, replaceQuartoCaption } from "./quarto-caption.js";
import { findMetadataTitle, pandocPercentTitleBlock, replaceMetadataTitle } from "./metadata-title.js";
import { parseBlockquote, serializeBlockquote } from "./blockquote.js";
import { parseMarkdownLineBlock } from "./markdown-line-block.js";
import { markdownMetadataFields, quartoMetadata, replaceQuartoMetadata } from "./quarto-metadata.js";
import { listTrail, markdownListMarker, needsNestedRender, nextMarkdownListMarker, parseNestedList, renderNestedList, validMarkdownListRows } from "./markdown-lists.js";
import { parseMarkdownDefinitionList, serializeMarkdownDefinitionList } from "./markdown-definition-list.js";
import { exampleAt, exampleLabels } from "./markdown-example-lists.js";
import { metadataBlockEnd } from "./markdown-metadata-block.js";
import { isLatexDeclaration, latexLogoAt } from "./markdown-raw-latex.js";
import { shortcodeEndLine } from "./quarto-shortcodes.js";
import { parseWithHeadings, referenceAtomEnd } from "./markdown-references.js";
// Lossless Markdown-family projection for the ProseMirror prototype. Anything
// outside the small supported subset stays as an opaque native source block.
const node = (type, attrs = {}, content) => ({
  type,
  ...(Object.keys(attrs).length ? { attrs } : {}),
  ...(content?.length ? { content } : {}),
});

const withSource = (value, raw, format, leading = "", trailing = "") => {
  value.attrs ||= {};
  Object.assign(value.attrs, { raw, format, leading, trailing });
  value.attrs.original = fingerprint(value);
  return value;
};
const text = (value, format = null) => value ? { type: "text", text: format === "markdown" || format === "quarto" ? decodeMarkdownInline(value) : value } : null;

function inline(source, format, context = {}, ownership = null) {
  if (!ownership && context.inlineOwnership) ownership = { runs: [] };
  const owners = ownership ? new WeakMap() : null;
  const owned = (value, from, to, contentFrom = from, contentTo = to) => {
    if (!value || !owners) return value;
    const size = value.type === "text" ? value.text.length : 1;
    const literal = value.type === "text" && source.slice(contentFrom, contentTo) === value.text;
    const runs = [];
    const kind = value.type === "text" ? literal ? "text" : "opaque" : "atom";
    let children = null;
    if (value.type === "text" && !literal && ["markdown", "quarto"].includes(format)) {
      const pieces = [];
      const decoded = decodeMarkdownInline(source.slice(contentFrom, contentTo), run => pieces.push({
        kind: run.decoded ? "opaque" : "text", sourceFrom:run.from,sourceTo:run.to,visualFrom:run.visualFrom,visualTo:run.visualTo,
      }));
      if (decoded === value.text) children = pieces;
    }
    recordOwnership(runs, {sourceFrom:from, sourceTo:to, visualFrom:0, visualTo:size, kind,
      ...(children || contentFrom !== from || contentTo !== to ? {bodyFrom:contentFrom, bodyTo:contentTo,
        children:children || [{kind,sourceFrom:0,sourceTo:contentTo-contentFrom,visualFrom:0,visualTo:size}]} : {})});
    owners.set(value,runs);
    return value;
  };
  const carry = (original, next) => { if (owners?.has(original)) owners.set(next,owners.get(original)); return next; };
  const wrapOwned = (items, from, openEnd, closeStart, to) => {
    if (!owners || !items.length || items.some(item=>!owners.has(item))) return;
    const first=items[0],last=items.at(-1),size=last.type === "text" ? last.text.length : 1;
    owners.set(first,[{kind:"hidden",sourceFrom:from,sourceTo:openEnd,visualFrom:0,visualTo:0},...owners.get(first)]);
    owners.set(last,[...owners.get(last),{kind:"hidden",sourceFrom:closeStart,sourceTo:to,visualFrom:size,visualTo:size}]);
  };
  let spanSequence = 0;
  const pattern = format === "org"
    ? /\$([^$\n]+)\$|\*\*([^*]+)\*\*|\*([^*\n]+)\*|\/([^/\n]+)\//g
    : /\$([^$\s](?:[^$\n]*?[^$\s])?)\$(?!\d)|(-{2,}|\\ |(?:\\| {2,})\r?\n)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\n]+)\*|_([^_\n]+)_/g;
  const result = [];
  const rawInline = (value) => node("raw_inline", { value, format });
  const inlineMarkupBasic = (plain, validPairs = null, base = 0) => {
    const items = [];
    let cursor = 0;
    // Mask escaped emphasis delimiters without shifting indices. Read the
    // contents from the original string so math keeps its native spelling.
    let scan = format !== "org" && plain.includes("\\")
      ? plain.replace(/\\([\\*_$-])/g, (_escape, char) => char === "$" ? "\uE000\uE001" : "  ") : plain;
    if (format !== "org" && validPairs) {
      const allowed = new Set();
      for (const pair of validPairs) {
        for (let at = pair.from; at < pair.openEnd; at++) allowed.add(at);
        for (let at = pair.closeStart; at < pair.closeEnd; at++) allowed.add(at);
      }
      scan = scan.replace(/[*_]/g, (char, at) => allowed.has(at) ? char : " ");
    }
    for (const match of scan.matchAll(pattern)) {
      const start = match.index;
      if (start > cursor) items.push(owned(text(plain.slice(cursor, start), format), base + cursor, base + start));
      if (match[1] !== undefined) {
        const value = plain.slice(start + 1, start + match[0].length - 1);
        items.push(owned(node("math_inline", { value, originalValue: value, format }), base + start, base + start + match[0].length));
      } else if (format !== "org" && match[2] !== undefined) {
        const run = plain.slice(start, start + match[2].length);
        if (run !== match[2]) items.push(text(run, format));
        else if (run.endsWith("\n")) items.push(node("hard_break", { raw: run, format }));
        else if (run === "\\ ") items.push(node("literal", { value: "\u00a0", raw: run, format }));
        else if (/https?:\/\/\S*$/.test(plain.slice(0, start))) items.push(text(run, format));
        else if (run === "--" && /\s/.test(plain[start - 1] || "") && /\s/.test(plain[start + 2] || "")) items.push(text(run, format));
        else if (run.length === 2 || run.length === 3) items.push(node("literal", { value: run.length === 2 ? "–" : "—", raw: run, format }));
        else items.push(text(run, format));
      } else {
        const slots = format === "org" ? [2, 3, 4] : [3, 4, 5, 6];
        const slot = slots.find(index => match[index] !== undefined);
        const strong = format === "org" ? slot !== 4 : slot === 3 || slot === 4;
        const open = match[0].slice(0, (match[0].length - match[slot].length)/2);
        const inner = plain.slice(start + open.length, start + match[0].length - open.length);
        items.push(owned({ ...text(inner, format), marks: [{ type: strong ? "strong" : "em", attrs: { sourceOpen: open, sourceClose: open } }] }, base + start, base + start + match[0].length, base + start + open.length, base + start + match[0].length - open.length));
      }
      cursor = start + match[0].length;
    }
    if (cursor < plain.length) items.push(owned(text(plain.slice(cursor), format), base + cursor, base + plain.length));
    return items.filter(Boolean);
  };
  const emphasisPairs = plain => {
    const found = [], stack = [];
    const escapedAt = index => {
      let count = 0;
      for (let at = index - 1; at >= 0 && plain[at] === "\\"; at--) count++;
      return count % 2 === 1;
    };
    const word = char => Boolean(char && /[\p{L}\p{N}]/u.test(char));
    for (let i = 0; i < plain.length;) {
      if (plain[i] === "`" && !escapedAt(i)) {
        let end = i + 1;
        while (plain[end] === "`") end++;
        const delimiter = plain.slice(i, end);
        let close = end;
        while ((close = plain.indexOf(delimiter, close)) >= 0 && escapedAt(close)) close += delimiter.length;
        i = close < 0 ? end : close + delimiter.length;
        continue;
      }
      if (plain[i] === "$" && !escapedAt(i)) {
        const delimiter = plain[i + 1] === "$" ? "$$" : "$";
        let close = i + delimiter.length;
        while ((close = plain.indexOf(delimiter, close)) >= 0 && escapedAt(close)) close += delimiter.length;
        i = close < 0 ? i + delimiter.length : close + delimiter.length;
        continue;
      }
      const marker = plain[i];
      if ((marker !== "*" && marker !== "_") || escapedAt(i)) { i++; continue; }
      let end = i + 1;
      while (plain[end] === marker) end++;
      const length = end - i;
      if (length > 3) { i = end; continue; }
      const delimiter = marker.repeat(length);
      const before = plain[i - 1] || "";
      const after = plain[end] || "";
      const canOpen = Boolean(after) && !/\s/.test(after) && !(marker === "_" && word(before));
      const canClose = Boolean(before) && !/\s/.test(before) && !(marker === "_" && word(after));
      const top = stack.at(-1);
      if (canClose && top?.delimiter === delimiter) {
        stack.pop();
        found.push({ ...top, closeStart: i, closeEnd: end, to: end });
      } else if (canOpen) {
        stack.push({ from: i, openEnd: end, to: null, delimiter, type: length === 3 ? "combined" : length === 2 ? "strong" : "em" });
      }
      i = end;
    }
    return found.filter(pair => pair.to != null).sort((a, b) => a.from - b.from || b.to - a.to);
  };
  const inlineMarkup = (plain, base = 0) => {
    if (format === "org" || !/[*_]/.test(plain)) return inlineMarkupBasic(plain, null, base);
    const pairs = emphasisPairs(plain);
    // The fallback regex cannot tell an unmatched opener from a closer, so
    // it may turn malformed text such as `*bold stuff *blah blah` into a mark.
    // Keep malformed delimiter runs literal while still parsing other inline
    // syntax such as math in the same text range.
    if (!pairs.length) return inlineMarkupBasic(plain, pairs, base);
    let furthest = -1, nested = false;
    const outer = [];
    for (const pair of pairs) {
      if (pair.from < furthest) nested = true;
      if (pair.type === "combined") nested = true;
      if (pair.from >= furthest) {
        outer.push(pair);
        furthest = pair.to;
      }
    }
    if (!nested) return inlineMarkupBasic(plain, pairs, base);
    const items = [];
    let cursor = 0;
    for (const pair of outer) {
      if (pair.from < cursor) continue;
      items.push(...inlineMarkupBasic(plain.slice(cursor, pair.from), [], base + cursor));
      const original = plain.slice(pair.from, pair.to);
      const inner = inlineMarkup(plain.slice(pair.openEnd, pair.closeStart), base + pair.openEnd);
      if (!inner.length || inner.some(item => item.type !== "text" || (item.marks || []).some(mark =>
        !["strong", "em", "em_nested"].includes(mark.type) ||
        pair.type === "combined" || mark.type === pair.type && pair.type !== "em" || mark.type === "em_nested" && pair.type === "em"))) {
        items.push(owned(rawInline(original), base + pair.from, base + pair.to));
      } else if (pair.type === "combined") {
        wrapOwned(inner, base + pair.from, base + pair.openEnd, base + pair.closeStart, base + pair.to);
        const sourceId = `markdown-emphasis-${++spanSequence}`;
        for (const item of inner) {
          const marks = (item.marks || []).map((mark, index) => ({
            ...mark, attrs: { ...mark.attrs, sourceOrder: (mark.attrs?.sourceOrder ?? index) + 2 },
          }));
          marks.push(
            { type: "strong", attrs: { sourceOpen: pair.delimiter.slice(0, 2), sourceClose: pair.delimiter.slice(0, 2), sourceId: `${sourceId}-strong`, sourceOrder: 0 } },
            { type: "em", attrs: { sourceOpen: pair.delimiter[2], sourceClose: pair.delimiter[2], sourceId: `${sourceId}-em`, sourceOrder: 1 } },
          );
          items.push(carry(item, { ...item, marks: marks.sort((a, b) => a.attrs.sourceOrder - b.attrs.sourceOrder) }));
        }
      } else {
        wrapOwned(inner, base + pair.from, base + pair.openEnd, base + pair.closeStart, base + pair.to);
        const sourceId = `markdown-emphasis-${++spanSequence}`;
        for (const item of inner) {
          const marks = (item.marks || []).map((mark, index) => ({
            ...mark,
            ...(pair.type === "em" && mark.type === "em" ? { type: "em_nested" } : {}),
            attrs: { ...mark.attrs, sourceOrder: (mark.attrs?.sourceOrder ?? index) + 1 },
          }));
          marks.push({ type: pair.type, attrs: { sourceOpen: pair.delimiter, sourceClose: pair.delimiter, sourceId, sourceOrder: 0 } });
          marks.sort((a, b) => (a.attrs?.sourceOrder ?? 0) - (b.attrs?.sourceOrder ?? 0));
          items.push(carry(item, { ...item, marks }));
        }
      }
      cursor = pair.to;
    }
    items.push(...inlineMarkupBasic(plain.slice(cursor), [], base + cursor));
    return items.filter(Boolean);
  };
  const inlineStyles = (plain, base = 0) => {
    const styled = /\[([^\[\]\n]+)\](\{[^{}\n]*\})|~~(\S(?:[^\n]*?\S)?)~~|\^((?:\\ |[^\s^])+?)\^|~((?:\\ |[^~\s])+?)~|(?<!=)==([^=\s](?:[^=\r\n]*?[^=\s])?)==(?!=)/g;
    const items = [];
    let cursor = 0;
    for (const match of plain.matchAll(styled)) {
      const start = match.index;
      if (start > cursor) items.push(...inlineMarkup(plain.slice(cursor, start), base + cursor));
      const [, span, attributes, strike, sup, sub, highlight] = match;
      const content = span ?? strike ?? sup ?? sub ?? highlight;
      const open = span ? "[" : strike ? "~~" : sup ? "^" : highlight ? "==" : "~";
      const close = span ? `]${attributes}` : open;
      let type = strike ? "strike" : sup ? "superscript" : highlight ? "highlight" : "subscript";
      if (span) {
        const classes = attributes.slice(1, -1).split(/\s+/);
        type = classes.includes(".strikeout") ? "strike" : classes.includes(".smallcaps") ? "smallcaps" : classes.includes(".underline") ? "underline" : "span";
      }
      const inner = inlineMarkup(sup || sub ? content.replaceAll("\\ ", " ") : content);
      if (inner.some(item => item.type !== "text")) items.push(rawInline(match[0]));
      else {
        const outer = { type, attrs: { sourceOpen: open, sourceClose: close, sourceId: `markdown-span-${++spanSequence}`, ...(type === "span" ? { attributes: attributes.slice(1, -1) } : {}) } };
        items.push(...inner.map(item => ({ ...item, marks: [...("marks" in item && Array.isArray(item.marks) ? item.marks : []).map(mark =>
          ["strong", "em", "em_nested"].includes(mark.type) ? { ...mark, attrs: { ...mark.attrs, sourceOrder: 2 } } : mark), outer] })));
      }
      cursor = start + match[0].length;
    }
    if (cursor < plain.length) items.push(...inlineMarkup(plain.slice(cursor), base + cursor));
    return items.filter(Boolean);
  };
  if (format === "org") return inlineMarkup(source);

  const escaped = (value, index) => {
    let slashes = 0;
    for (let i = index - 1; i >= 0 && value[i] === "\\"; i--) slashes++;
    return slashes % 2 === 1;
  };
  const bracketEnd = (value, start) => {
    let depth = 0;
    for (let i = start; i < value.length; i++) {
      if (escaped(value, i)) continue;
      if (value[i] === "[") depth++;
      else if (value[i] === "]" && --depth === 0) return i;
    }
    return -1;
  };
  const linkEnd = (value, start) => {
    if (value[start] !== "[") return -1;
    const labelEnd = bracketEnd(value, start);
    if (labelEnd < 0 || value[labelEnd + 1] !== "(") return -1;
    let depth = 0;
    let quote = null;
    for (let i = labelEnd + 1; i < value.length; i++) {
      if (escaped(value, i)) continue;
      const char = value[i];
      if (quote) { if (char === quote) quote = null; continue; }
      if (char === "\"" || char === "'") { quote = char; continue; }
      if (char === "(") depth++;
      else if (char === ")" && --depth === 0) return i + 1;
    }
    return -1;
  };
  const inlineFootnoteEnd = (value, start) => {
    if (!value.startsWith("^[", start)) return -1;
    let depth = 1;
    for (let i = start + 2; i < value.length; i++) {
      if (escaped(value, i)) continue;
      if (value[i] === "[") depth++;
      else if (value[i] === "]" && --depth === 0) return i + 1;
    }
    return -1;
  };
  const protectedAt = (value, start) => {
    if (value[start] === "\\" && !escaped(value, start)) {
      const logo = context.plainLatex ? null : latexLogoAt(value, start, inlineStyles);
      if (logo) return logo;
      const command = /^\\textbf(?![A-Za-z@])[ \t]*\{/.exec(value.slice(start));
      if (command) {
        const open = start + command[0].length - 1;
        let depth = 0;
        for (let at = open; at < value.length; at++) {
          if (escaped(value, at)) continue;
          if (value[at] === "{") depth++;
          else if (value[at] === "}" && --depth === 0) return value.slice(start, at + 1);
        }
      }
    }
    if (format === "quarto" && value.startsWith("${", start) && !escaped(value, start)) {
      // Literal identifier interpolation; larger expressions stay native source.
      const interpolation = /^\$\{[A-Za-z_$][\w$]*\}/.exec(value.slice(start));
      if (interpolation) return interpolation[0];
    }
    // Markdown math owns its contents: backticks and @ signs there are not
    // code spans or citations. Leave it in the plain chunk for math parsing.
    if (value[start] === "$" && value[start + 1] !== "$") {
      const math = /^\$([^$\n]+)\$/.exec(value.slice(start));
      if (math) return { math: true, length: math[0].length };
    }
    // Quarto shows an escaped shortcode as text. All its braces belong to it.
    const escapedShortcode = value.startsWith("{{{<", start) && !escaped(value, start)
      ? /^\{{3}<(?:(?!>\}\})[\s\S])*>\}{3}/.exec(value.slice(start)) : null;
    if (escapedShortcode) return escapedShortcode[0];
    if (value.startsWith("{{<", start) || value.startsWith("{{%", start)) {
      const close = value.startsWith("{{<", start) ? ">}}" : "%}}";
      const end = value.indexOf(close, start + 3);
      if (end >= 0) return value.slice(start, end + close.length);
    }
    if (value[start] === "`" && !escaped(value, start)) {
      let runEnd = start + 1;
      while (value[runEnd] === "`") runEnd++;
      const fence = value.slice(start, runEnd);
      let at = runEnd;
      while ((at = value.indexOf(fence, at)) >= 0) {
        if (!escaped(value, at) && value[at - 1] !== "`") {
          let after = at + fence.length;
          while (value[after] === "`") after++;
          if (after - at === fence.length) {
            const rawFormat = (format === "markdown" || format === "quarto")
              ? /^\{=[A-Za-z][\w-]*\}/.exec(value.slice(after))?.[0] : null;
            return value.slice(start, after + (rawFormat?.length || 0));
          }
        }
        at += fence.length;
      }
    }
    if (value[start] === "!" && value[start + 1] === "[" && !escaped(value, start)) {
      const link = linkEnd(value, start + 1);
      if (link > 0) {
        let end = link;
        if (value[end] === "{") {
          let depth = 0;
          for (let at = end; at < value.length; at++) {
            if (escaped(value, at)) continue;
            if (value[at] === "{") depth++;
            else if (value[at] === "}" && --depth === 0) { end = at + 1; break; }
          }
        }
        return value.slice(start, end);
      }
    }
    if (value[start] === "[" && !escaped(value, start)) {
      const end = bracketEnd(value, start);
      if (end >= 0) {
        const token = value.slice(start, end + 1);
        const link = linkEnd(value, start);
        if (link > 0) return value.slice(start, link);
        if (/(?:\[|[\s;])(?:-?@[\w:.][\w:.+-]*)/.test(token)) return token;
      }
    }
    const citation = /^-?@[\w:.][\w:.+-]*(?:\[[^\]\n]*\])?/.exec(value.slice(start))?.[0]?.replace(/[.,;:!?]+$/, "");
    if (citation && !/[\w]/.test(value[start - 1] || "")) return citation;
    return null;
  };

  const narrativeLocatorAt = (value, start) => {
    const whitespace = /^[ \t]+/.exec(value.slice(start))?.[0] || "";
    const open = start + whitespace.length;
    if (!whitespace || value[open] !== "[") return null;
    const close = value.indexOf("]", open + 1);
    if (close < 0 || /[\r\n\[]/.test(value.slice(open + 1, close))) return null;
    const text = value.slice(open + 1, close);
    if (!text.trim() || text.startsWith("^") || /^-?@/.test(text) || ["(", "["].includes(value[close + 1])) return null;
    return { between: whitespace, raw: value.slice(open, close + 1), text };
  };

  const citationAt = (value, start) => {
    const braced = /^@\{([\w:.][\w:.+-]*)\}/.exec(value.slice(start));
    if (braced) return { key: braced[1], raw: braced[0], braced: true };
    const candidate = /^@([\w:.][\w:.+-]*)/.exec(value.slice(start));
    if (!candidate) return null;
    const raw = candidate[0];
    const locator = narrativeLocatorAt(value, start + candidate[0].length);
    if (!locator || /[.:]$/.test(raw)) return null;
    return { key: raw.slice(1), raw, locator, braced: false };
  };

  let plainStart = 0;
  for (let i = 0; i < source.length;) {
    const nativeSpan = (format === "markdown" || format === "quarto") && source.startsWith("<span", i) && !escaped(source, i)
      ? /^<span\b[^>\r\n]*>/.exec(source.slice(i)) : null;
    if (nativeSpan) {
      const close = source.indexOf("</span>", i + nativeSpan[0].length);
      if (close >= 0 && !/[\r\n]/.test(source.slice(i, close))) {
        result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
        const content = source.slice(i + nativeSpan[0].length, close);
        const children = inline(content, format, { ...context, plainLatex: true });
        if (children.length && !content.includes("<") && children.every(item => item.type === "text")) {
          const mark = { type: "span", attrs: { sourceOpen: nativeSpan[0], sourceClose: "</span>",
            sourceId: `markdown-span-${++spanSequence}`, attributes: nativeSpan[0].slice(5, -1) } };
          result.push(...children.map(item => ({ ...item, marks: [...(item.marks || []), mark] })));
          i = close + 7;
          plainStart = i;
          continue;
        }
        result.push(rawInline(source.slice(i, close + 7)));
        i = close + 7;
        plainStart = i;
        continue;
      }
    }
    const code = (format === "markdown" || format === "quarto") && source[i] === "`" && !escaped(source, i)
      ? /^(\`+)(?!`)([^\r\n]*?)\1(\{[^{}\r\n]*\})?/.exec(source.slice(i)) : null;
    if (code && code[2].length && code[3] && /^\{(?:[.#]|[A-Za-z_][\w-]*\s*=)/.test(code[3])) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      const mark = { type: "code", attrs: { sourceOpen: code[1], sourceClose: code[1] + (code[3] || ""),
        sourceId: `markdown-code-${++spanSequence}` } };
      const item = code[2] ? { type: "text", text: code[2] } : null;
      if (item) result.push({ ...item, marks: [mark] });
      i += code[0].length;
      plainStart = i;
      continue;
    }
    const kbd = (format === "markdown" || format === "quarto") && source[i] === "<" && !escaped(source, i)
      ? /^(<kbd>)([^<>\r\n]+)(<\/kbd>)/i.exec(source.slice(i)) : null;
    if (kbd) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      const item = text(kbd[2], format);
      if (item) result.push({ ...item, marks: [{ type: "kbd", attrs: {
        sourceOpen: kbd[1], sourceClose: kbd[3],
        sourceId: `markdown-kbd-${++spanSequence}`, sourceOrder: 0,
      } }] });
      i += kbd[0].length;
      plainStart = i;
      continue;
    }
    const autolink = source[i] === "<" && !escaped(source, i) && (format === "markdown" || format === "quarto")
      ? /^<(?:https?:\/\/[^<>\s]+|mailto:[^<>\s]+|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)>/.exec(source.slice(i))?.[0]
      : null;
    if (autolink) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      result.push(owned(rawInline(autolink), i, i + autolink.length));
      i += autolink.length;
      plainStart = i;
      continue;
    }
    const inlineFootnoteEndAt = source.startsWith("^[", i) && !escaped(source, i) && (format === "markdown" || format === "quarto")
      ? inlineFootnoteEnd(source, i) : -1;
    if (inlineFootnoteEndAt > 0) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      result.push(rawInline(source.slice(i, inlineFootnoteEndAt)));
      i = inlineFootnoteEndAt;
      plainStart = i;
      continue;
    }
    if ((format === "markdown" || format === "quarto") && source[i] === "@" && !escaped(source, i) &&
        !/[\p{L}\p{N}_]/u.test(source[i - 1] || "")) {
      const citation = citationAt(source, i);
      if (citation) {
        result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
        result.push(owned(node("citation", {
          value: citation.key, originalValue: citation.key, raw: citation.raw, format,
          ...(citation.braced ? {} : { narrative: true }),
        }), i, i + citation.raw.length));
        i += citation.raw.length;
        const locator = citation.locator;
        if (locator) {
          const between = locator.between;
          if (between) result.push(text(between, format));
          result.push({ type: "text", text: locator.text, marks: [{ type: "citation_locator", attrs: {
            sourceOpen: "[", sourceClose: "]", sourceId: `citation-locator-${++spanSequence}`, sourceOrder: 0,
          } }] });
          i += between.length + locator.raw.length;
        }
        plainStart = i;
        continue;
      }
    }
    const footnote = source[i] === "[" && source[i - 1] !== "!" && (format === "markdown" || format === "quarto") && !escaped(source, i)
      ? /^\[\^([^\]\r\n]+)\]/.exec(source.slice(i)) : null;
    if (footnote && source[i + footnote[0].length] !== "(") {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      const label = footnote[1];
      result.push(node("literal", { value: label, raw: footnote[0], format }));
      i += footnote[0].length;
      plainStart = i;
      continue;
    }
    const reference = source[i] === "[" && (format === "markdown" || format === "quarto") && !escaped(source, i)
      ? parseReferenceLinkAt(source, i, context.referenceDefinitions) : null;
    let shortcut = null;
    if (!reference && source[i] === "[" && (format === "markdown" || format === "quarto") && !escaped(source, i)) {
      const end = bracketEnd(source, i);
      if (end > i && source[i - 1] !== "!" && source[i - 1] !== "]" &&
          !["(", "[", "{"].includes(source[end + 1])) {
        const label = source.slice(i + 1, end);
        const definition = context.referenceDefinitions?.get(normalizeReferenceLabel(label));
        if (definition) shortcut = {
          from: i, to: end + 1, text: label, destination: definition.destination, title: definition.title,
          sourceOpen: "[", sourceClose: "]",
          editable: /^[\p{L}\p{N} _.-]+$/u.test(label),
        };
      }
    }
    const referenceLink = reference || shortcut;
    if (referenceLink) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      if (referenceLink.editable) result.push({ type: "text", text: referenceLink.text, marks: [{ type: "link", attrs: {
        destination: referenceLink.destination, title: referenceLink.title,
        sourceOpen: referenceLink.sourceOpen, sourceClose: referenceLink.sourceClose,
        ...(shortcut ? { sourceId: `markdown-shortcut:${referenceLink.text}` } : {}),
      } }] });
      else result.push(rawInline(source.slice(referenceLink.from, referenceLink.to)));
      i = referenceLink.to;
      plainStart = i;
      continue;
    }
    // `plainLatex` marks a span, a link label or the title, where source atoms stay text.
    const atomEnd = !context.plainLatex && (source[i] === "[" || source[i] === "!" && source[i + 1] === "[") && !escaped(source, i)
      ? referenceAtomEnd(source, i, bracketEnd(source, source[i] === "!" ? i + 1 : i), context, value => inline(value, format, { ...context, plainLatex: true })) : -1;
    if (atomEnd > 0) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart), rawInline(source.slice(i, atomEnd)));
      i = plainStart = atomEnd;
      continue;
    }
    const link = source[i] === "[" && !escaped(source, i) && parseLinkAt(source, i, format);
    if (link) {
      result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
      if (link.editable) result.push({ type: "text", text: link.text, marks: [{ type: "link", attrs: {
        destination: link.destination, title: link.title,
        sourceOpen: link.sourceOpen, sourceClose: link.sourceClose,
      } }] });
      else if (format === "markdown" || format === "quarto") {
        const children = inline(link.text, format, { ...context, plainLatex: true });
        if (!children.length || children.some(child => child.type !== "text" || child.marks?.some(mark => mark.type === "link"))) result.push(rawInline(source.slice(link.from, link.to)));
        else {
          const wrapper = { type: "link", attrs: {
            destination: link.destination, title: link.title,
            sourceOpen: link.sourceOpen, sourceClose: link.sourceClose, sourceOrder: 0,
          } };
          for (const child of children) {
            const marks = (child.marks || []).map((mark, index) => ({
              ...mark, attrs: { ...mark.attrs, sourceOrder: (mark.attrs?.sourceOrder ?? index) + 1 },
            }));
            marks.push(wrapper);
            child.marks = marks.sort((a, b) => a.attrs.sourceOrder - b.attrs.sourceOrder);
          }
          result.push(...children);
        }
      } else result.push(rawInline(source.slice(link.from, link.to)));
      i = link.to;
      plainStart = i;
      continue;
    }
    const example = source[i] === "(" && format !== "org" && !context.plainLatex && !escaped(source, i);
    const raw = example && exampleAt(source, i, context.exampleLabels) || protectedAt(source, i);
    if (!raw) { i++; continue; }
    if (typeof raw !== "string") {
      i += raw.length;
      continue;
    }
    result.push(...inlineStyles(source.slice(plainStart, i), plainStart));
    result.push(owned(rawInline(raw), i, i + raw.length));
    i += raw.length;
    plainStart = i;
  }
  if (plainStart < source.length) result.push(...inlineStyles(source.slice(plainStart), plainStart));
  if (ownership) {
    const runs = [];
    let visual = 0, native = 0;
    for (let index=0;index<result.length;) {
      const item=result[index], known=owners.get(item);
      if (known) {
        runs.push(...shiftOwnership(known, 0, visual));
        native=known.at(-1).sourceTo;
        visual+=item.type === "text" ? item.text.length : 1;
        index++;
      } else {
        const start=visual;
        while(index<result.length&&!owners.has(result[index])) {
          visual+=result[index].type === "text" ? result[index].text.length : 1;
          index++;
        }
        const end=index<result.length ? owners.get(result[index])[0].sourceFrom : source.length;
        runs.push({kind:"opaque",sourceFrom:native,sourceTo:end,visualFrom:start,visualTo:visual});
        native=end;
      }
    }
    ownership.runs=runs;
    if (context.inlineOwnership) rememberInlineOwnership(context.inlineOwnership, result, source.length, runs);
  }
  return result;
}

/** Diagnostic parser ownership only; production position mapping is unchanged. */
export function parseMarkdownInlineOwnership(source, format = "markdown", context = {}) {
  const ownership={runs:[]};
  const content=inline(source,format,context,ownership);
  return {content,runs:ownership.runs,sourceLength:source.length,visualLength:inlineSize(content)};
}

function linesWithOffsets(source) {
  const lines = [];
  let start = 0;
  while (start < source.length) {
    let end = source.indexOf("\n", start);
    end = end < 0 ? source.length : end + 1;
    lines.push({ value: source.slice(start, end), start, end });
    start = end;
  }
  return lines;
}

function refsDivOpening(line) {
  return /^ {0,3}(:{3,})[ \t]+\{#refs\}[ \t]*$/.exec(line);
}

function pandocMultilineTableEnd(lines, start) {
  const content = index => lines[index]?.value.replace(/\r?\n$/, "") || "";
  const fullRule = /^[ \t]*-{3,}[ \t]*$/;
  const top = content(start);
  if (!fullRule.test(top) || !content(start + 1).trim()) return -1;
  const topWidth = (top.match(/-/g) || []).length;
  const separator = content(start + 2);
  if (!/^[ \t-]+$/.test(separator) || [...separator.matchAll(/-{3,}/g)].length < 2) return -1;
  for (let index = start + 3; index < lines.length; index++) {
    const candidate = content(index);
    if (fullRule.test(candidate) && (candidate.match(/-/g) || []).length >= topWidth) return index;
  }
  return -1;
}

function splitBlocks(source, format, blockKinds = null) {
  const lines = linesWithOffsets(source);
  const result = [];
  let start = 0, fence = null, math = false, inList = false, afterList = false, inQuote = false, inIndentedCode = false, inFootnoteContinuation = false, divFences = [];
  const push = (end, kind = "normal") => {
    if (end > start) {
      result.push(source.slice(start, end));
      blockKinds?.push(kind);
    }
    start = end;
  };
  const isHeading = value => format === "org" ? /^\*+\s/.test(value) : /^#{1,6}[ \t]+/.test(value);
  const definitionMarker = value => /^[ \t]*[:~][ \t]+/.test(value);
  const definitionTermAt = index => {
    const value = lines[index]?.value.replace(/\r?\n$/, "");
    if (!value?.trim() || /^[ \t]/.test(value) || definitionMarker(value) || /^\|.*\|[ \t]*$/.test(value)) return false;
    let next = index + 1;
    while (next < lines.length && !lines[next].value.trim()) next++;
    return definitionMarker(lines[next]?.value.replace(/\r?\n$/, "") || "");
  };
  const descriptionListEnd = index => {
    if ((format !== "markdown" && format !== "quarto") || !definitionTermAt(index)) return null;
    let cursor = index, last = index;
    while (definitionTermAt(cursor)) {
      last = cursor++;
      while (cursor < lines.length && !lines[cursor].value.trim()) cursor++;
      while (cursor < lines.length && definitionMarker(lines[cursor].value.replace(/\r?\n$/, ""))) {
        last = cursor++;
        while (cursor < lines.length) {
          if (!lines[cursor].value.trim()) {
            let next = cursor;
            while (next < lines.length && !lines[next].value.trim()) next++;
            const nextLine = lines[next]?.value.replace(/\r?\n$/, "") || "";
            if (/^(?: {4,}|\t)/.test(nextLine) || definitionMarker(nextLine) || definitionTermAt(next)) {
              cursor = next;
              continue;
            }
            break;
          }
          if (!/^(?: {4,}|\t)/.test(lines[cursor].value)) break;
          last = cursor++;
        }
        while (cursor < lines.length && !lines[cursor].value.trim()) cursor++;
        if (!definitionMarker(lines[cursor]?.value.replace(/\r?\n$/, "") || "")) break;
      }
      while (cursor < lines.length && !lines[cursor].value.trim()) cursor++;
      if (!definitionTermAt(cursor)) break;
    }
    return { last, end: lines[last].end };
  };
  const isList = (value, index) => {
    if (format === "org") return /^[-+]\s+/.test(value);
    const marker = markdownListMarker(value);
    if (!marker) return false;
    if (marker.bullet || /^\d+[.)]$/.test(marker.token) || /^\([0-9]+\)$/.test(marker.token)) return true;
    // A word followed by a period is also common prose (for example, Dr. Smith).
    // Treat letter, Roman, and auto-number markers as lists only with a validated
    // adjacent run, never from an isolated line.
    const adjacent = i => lines[i]?.value.replace(/\r?\n$/, "") || "";
    return validMarkdownListRows([value, adjacent(index + 1)]) ||
      (inList && validMarkdownListRows([adjacent(index - 1), value]));
  };
  const indentedPipeTableAt = index => {
    const first = lines[index]?.value.replace(/\r?\n$/, "") || "";
    if (!/^[ \t]+\|/.test(first)) return false;
    let end = index;
    while (end < lines.length && /^[ \t]+\|/.test(lines[end].value.replace(/\r?\n$/, ""))) end++;
    if (end - index < 2) return false;
    return Boolean(parseTable(source.slice(lines[index].start, lines[end - 1].end), format));
  };
  for (let i = 0; i < lines.length; i++) {
    const { value, start: lineStart, end } = lines[i];
    const trimmed = value.trim();
    const description = !fence && !math && !divFences.length ? descriptionListEnd(i) : null;
    if (description) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      push(description.end);
      i = description.last;
      inList = false;
      afterList = false;
      inIndentedCode = false;
      continue;
    }
    const fenceMark = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    const indentedLine = /^(?: {4,}|\t)/.test(value);
    if (fence) {
      if (fenceMark?.[0] === fence[0] && fenceMark.length >= fence.length && trimmed === fenceMark) { fence = null; if (!divFences.length) push(end); }
      continue;
    }
    if (inIndentedCode) {
      if (indentedLine || !trimmed) continue;
      push(lineStart, "indented-code");
      inIndentedCode = false;
    }
    if (format === "markdown" || format === "quarto") {
      const tableEnd = !divFences.length && !math && trimmed.startsWith("---") ? pandocMultilineTableEnd(lines, i) : -1;
      if (tableEnd >= 0) {
        if (source.slice(start, lineStart).trim()) push(lineStart);
        push(lines[tableEnd].end);
        i = tableEnd;
        inList = false;
        afterList = false;
        continue;
      }
      const metadataEnd = !divFences.length && !math && trimmed.startsWith("---") ? metadataBlockEnd(lines, i) : -1;
      if (metadataEnd >= 0) {
        if (source.slice(start, lineStart).trim()) push(lineStart);
        push(lines[metadataEnd].end, "metadata");
        i = metadataEnd;
        inList = afterList = inFootnoteContinuation = false;
        continue;
      }
    }
    const quoteLine = (format === "markdown" || format === "quarto") && /^ {0,3}>/.test(value);
    const lazyQuoteLine = inQuote && !quoteLine && Boolean(trimmed) &&
      !/^(?:#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+|```|~~~|>|\$\$)/.test(trimmed);
    if (inQuote && !quoteLine && !lazyQuoteLine) { push(lineStart); inQuote = false; }
    if (fenceMark) {
      if (!divFences.length && source.slice(start, lineStart).trim()) push(lineStart);
      inList = false;
      fence = fenceMark;
      continue;
    }
    if (/^\$\$\s*(?:\{#[^{}\s]+\})?\s*$/.test(trimmed)) {
      if (!divFences.length && !math && lineStart > start && source.slice(start, lineStart).trim()) push(lineStart);
      math = !math;
      if (!divFences.length && !math) push(end);
      continue;
    }
    if (math) continue;
    if (divFences.length && (format === "quarto" || format === "markdown")) {
      const nested = /^[ \t]*(:{3,})[ \t]+(?:\{[^{}\r\n]*\}|[A-Za-z][\w-]*)/.exec(value);
      const close = /^(:{3,})[ \t]*$/.exec(trimmed);
      if (nested) divFences.push(nested[1].length);
      else if (close && close[1].length >= divFences.at(-1)) divFences.pop();
      if (!divFences.length) push(end);
      continue;
    }
    const nativeEnd = (format === "markdown" || format === "quarto") && !inQuote ? nativeDivEnd(source, lineStart) : null;
    if (nativeEnd != null) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      push(nativeEnd);
      inList = false;
      afterList = false;
      while (i + 1 < lines.length && lines[i + 1].start < nativeEnd) i++;
      continue;
    }
    const refs = format !== "org" && refsDivOpening(value.replace(/\r?\n$/, ""));
    if (refs) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      divFences = [refs[1].length];
      inList = false;
      continue;
    }
    const divOpening = format === "quarto" ? isQuartoDivOpening(value.replace(/\r?\n$/, ""))
      : format === "markdown" && /^[ \t]*:{3,}[ \t]+(?:\{[^{}\r\n]*\}|[A-Za-z][\w-]*)[ \t]*$/.test(value.replace(/\r?\n$/, ""));
    if (format === "quarto" && isQuartoCalloutOpening(value.replace(/\r?\n$/, "")) || divOpening) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      const fence = /^\s*(:{3,})/.exec(value)?.[1];
      divFences = [fence.length];
      inList = false;
      continue;
    }
    if (inFootnoteContinuation && trimmed && !indentedLine && !/^\[\^[^\]]+\]:/.test(trimmed)) inFootnoteContinuation = false;
    if (afterList && trimmed && !indentedLine && !isList(value.trimStart().replace(/\r?\n$/, ""), i)) afterList = false;
    if ((format === "markdown" || format === "quarto") && indentedLine && trimmed && !inList && !afterList && !inQuote && !inFootnoteContinuation && !source.slice(start, lineStart).trim()) {
      inIndentedCode = true;
      continue;
    }
    if (quoteLine) {
      if (!inQuote && source.slice(start, lineStart).trim()) push(lineStart);
      inQuote = true;
      inList = false;
      continue;
    }
    if (!trimmed) {
      if ((format === "markdown" || format === "quarto") && inList && indentedPipeTableAt(i + 1)) continue;
      if (source.slice(start, lineStart).trim()) push(end);
      else if (result.length) { result[result.length - 1] += value; start = end; }
      inList = false;
      continue;
    }
    if ((format === "markdown" || format === "quarto") && /^(?:\[\^?[^\]\r\n]+\]:)[ \t]+(?:<[^>\r\n]+>|\S+)/.test(trimmed)) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      if (trimmed.startsWith("[^")) inFootnoteContinuation = true;
      else push(end);
      inList = false;
      continue;
    }
    if (isHeading(trimmed) || /^\$\$[\s\S]+\$\$$/.test(trimmed)) {
      if (source.slice(start, lineStart).trim()) push(lineStart);
      push(end);
      continue;
    }
    if (isList(value.trimStart().replace(/\r?\n$/, ""), i)) {
      if (source.slice(start, lineStart).trim() && !inList) push(lineStart);
      inList = true;
      afterList = true;
      continue;
    }
    if (inList && !/^[ \t]/.test(value)) { push(lineStart); inList = false; }
    if (format === "quarto" && !inList && !inQuote) {
      const parseTo = to => inline(source.slice(start, to), format);
      for (let last; (last = shortcodeEndLine(lines, i, parseTo)) > i;) i = last;
    }
  }
  if (start < source.length) push(source.length, inIndentedCode ? "indented-code" : "normal");
  // Leading blank lines are retained before the first block, trailing blank
  // lines after the last block, and inter-block separators on the prior block.
  return result.filter(raw => raw.length > 0);
}

const markdownImage = /^!\[([^\]]*)\]\(([^\s)]+)([ \t]+"[^"]*")?\)(\{[^{}]*\})?$/;
const validCaptionAttributes = value => {
  if (typeof value !== "string" || !/^\{[^{}\r\n]+\}$/.test(value)) return false;
  const body = value.slice(1, -1).trim();
  const token = /(?:[A-Za-z][\w-]*=(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s{}]+)|#[A-Za-z0-9_.:-]+|\.[A-Za-z0-9_-]+)/y;
  let at = 0, count = 0;
  while (at < body.length) {
    while (/[ \t]/.test(body[at] || "")) at++;
    if (at >= body.length) break;
    token.lastIndex = at;
    const match = token.exec(body);
    if (!match) return false;
    at = token.lastIndex;
    count++;
  }
  return count > 0;
};
function parseMarkdownListWithTable(body, format, context) {
  if (format !== "markdown" && format !== "quarto") return null;
  const lines = linesWithOffsets(body);
  const firstText = lines[0]?.value.replace(/\r?\n$/, "") || "";
  const first = markdownListMarker(firstText);
  if (!first?.bullet) return null;
  let tableLine = 1;
  while (tableLine < lines.length && !lines[tableLine].value.trim()) tableLine++;
  if (tableLine === 1 || tableLine >= lines.length || !/^\s+\|/.test(lines[tableLine].value)) return null;
  const tableStart = lines[tableLine].start;
  let tableEndLine = tableLine;
  while (tableEndLine < lines.length && /^\s*\|/.test(lines[tableEndLine].value.replace(/\r?\n$/, ""))) tableEndLine++;
  const tableEnd = lines[tableEndLine - 1].end;
  if (body.slice(tableEnd).trim()) return null;
  const tableRaw = body.slice(tableStart, tableEnd);
  const table = parseTable(tableRaw, format, { parseInline: value => inline(value, format, context) });
  if (!table) return null;
  const itemText = first.text;
  const paragraph = node("paragraph", { raw: itemText, format }, inline(itemText, format, context));
  const item = node("list_item", {
    raw: first.marker,
    blockSeparator: body.slice(first.marker.length + itemText.length, tableStart),
  }, [paragraph, table]);
  return node("bullet_list", { format }, [item]);
}

function parseBlock(raw, format, context, blockKind = "normal") {
  if (blockKind === "indented-code" || blockKind === "metadata") return node("raw_block", { value: raw, format });
  const lead = raw.match(/^\s*/)?.[0] || "";
  const trail = format === "markdown" || format === "quarto" ? listTrail(raw) : raw.match(/\s*$/)?.[0] || "";
  const body = raw.slice(lead.length, raw.length - trail.length || raw.length);
  if (!body) return null;
  if (format === "markdown" || format === "quarto") {
    if (refsDivOpening(body.split(/\r?\n/, 1)[0])) return node("raw_block", { value: raw, format });
    const footnote = /^\[\^([^\]\r\n]+)\]:([ \t]*)([\s\S]*)$/.exec(body);
    if (footnote) {
      const prefix = `${lead}[^${footnote[1]}]:${footnote[2]}`;
      return withSource(node("paragraph", { format, leading: prefix }, inline(footnote[3], format, context)), raw, format, prefix, trail);
    }
    if (parseReferenceDefinition(body)) return node("raw_block", { value: raw, format });
    const quote = parseBlockquote(raw, format, (value, fmt) => inline(value, fmt, context), trail);
    if (quote) return quote;
  }
  if (format === "quarto") {
    const tableCaption = /^(Table:[ \t]*|:[ \t]+)([\s\S]*?)([ \t]+\{[^{}\r\n]*\})?$/.exec(body);
    if (tableCaption && tableCaption[2] && tableCaption[3]) {
      const attrs = validCaptionAttributes(tableCaption[3].trim());
      const leading = lead + tableCaption[1];
      const trailing = (attrs ? tableCaption[3] : "") + trail;
      return withSource(node("paragraph", { format }, inline(tableCaption[2] + (attrs ? "" : tableCaption[3]), format, context)), raw, format, leading, trailing);
    }
    const cell = parseQuartoCell(raw, { cellIndex: context.cellIndex });
    if (cell) { context.cellIndex++; return cell; }
    const callout = calloutNode(raw,
      body => parseBlockList(body, "quarto", context),
      inline,
    );
    if (callout) return callout;
    const listTable = parseQuartoListTable(raw, (text, fmt) => inline(text, fmt, context));
    if (listTable) return listTable;
    const div = parseQuartoDiv(raw, body => parseBlockList(body, "quarto", context));
    if (div) return div;
    if (isQuartoCalloutOpening(body.split("\n", 1)[0])) return node("raw_block", { value: raw, format });
    if (isQuartoDivOpening(body.split("\n", 1)[0])) return node("raw_block", { value: raw, format });
  }
  if (format === "markdown" || format === "quarto") {
    const native = parseNativeDiv(raw, format, inner => {
      const outer = context.nativeBody;
      context.nativeBody = true;
      try { return parseBlockList(inner, format, context); } finally { context.nativeBody = outer; }
    });
    if (native) return native;
    // A complete div (one or more lines, no blank lines) inside a native div stays exact raw source.
    // Prose beside it, as in two divs separated by prose, stays editable.
    if (context.nativeBody && isSingleDivBlock(body)) return node("raw_block", { value: raw, format });
  }
  if ((format === "markdown" || format === "quarto") && /^<section\b[\s\S]*<\/section\s*>$/i.test(body)) {
    return node("raw_block", { value: raw, format });
  }
  if ((format === "markdown" || format === "quarto") && /^\\begin\{center\}[\s\S]*?\\end\{center\}$/.test(body)) {
    return node("raw_block", { value: raw, format });
  }
  if ((format === "markdown" || format === "quarto") && /^\\newpage$/.test(body)) {
    return node("raw_block", { value: raw, format });
  }
  if ((format === "markdown" || format === "quarto") && isLatexDeclaration(body)) {
    return node("raw_block", { value: raw, format });
  }
  if (format === "markdown") {
    const div = parseMarkdownDiv(raw, body => parseBlockList(body, "markdown", context));
    if (div) return div;
  }
  if (/^(?:```|~~~)/.test(body) || /^<!--/.test(body)) {
    const caption = format === "quarto" ? quartoCaption(raw) : null;
    if (caption) {
      const text = caption.value;
      return node("raw_block", { value: raw, format }, [{ type: "paragraph", attrs: { raw: text, format }, content: text ? [{ type: "text", text }] : [] }]);
    }
    return node("raw_block", { value: raw, format });
  }
  if (format === "markdown" || format === "quarto") {
    const htmlTable = parseMarkdownHtmlTable(raw, format);
    if (htmlTable) return htmlTable;
    const table = parseTable(raw, format, { parseInline: text => inline(text, format, context) });
    if (table) return table;
    const lineBlock = parseMarkdownLineBlock(body, format, text => inline(text, format, context));
    if (lineBlock) return withSource(lineBlock, raw, format, lead + lineBlock.attrs.leading, trail);
    const listTable = parseMarkdownListWithTable(body, format, context);
    if (listTable) return withSource(listTable, raw, format, lead, trail);
    const definition = parseMarkdownDefinitionList(raw, format, text => inline(text, format, context));
    if (definition) return withSource(definition, raw, format, lead, trail);
  }
  if (format !== "org") {
    const image = markdownImage.exec(body);
    if (image) return withSource(node("figure", { src: image[2], options: image[3] || "", graphicsOptions: image[4] || "", label: /\{#([^\s}]+)[^}]*\}/.exec(image[4] || "")?.[1] || "", format }, [
      node("paragraph", {}, inline(image[1], format, context)),
    ]), raw, format, lead, trail);
    const setext = /^([^\r\n]+)(\r?\n)([ \t]{0,3}(=+|-+)[ \t]*)$/.exec(body);
    // `- One` with an empty item `- ` below it is a list, not an underlined title.
    const emptyItem = setext && markdownListMarker(setext[1]) && markdownListMarker(setext[3]);
    if (setext && !emptyItem) return withSource(node("heading", {
      level: setext[4][0] === "=" ? 1 : 2, command: "setext", format,
    }, inline(setext[1], format, context)), raw, format, lead, trail);
    const heading = /^(#{1,6})([ \t]+)([\s\S]*)$/.exec(body);
    if (heading) {
      let title = heading[3];
      let suffix = "";
      const attrBlock = /((?:^|[ \t]+)\{[^{}\r\n]+\})$/.exec(title);
      if (attrBlock && (validCaptionAttributes(attrBlock[1].trim()) || attrBlock[1].trim() === "{-}")) {
        suffix = attrBlock[1];
        title = title.slice(0, -suffix.length);
      }
      const closing = /((?:^|[ \t]+)#+[ \t]*)$/.exec(title);
      if (closing) { suffix = closing[1] + (suffix ? suffix : ""); title = title.slice(0, closing.index); }
      // Without a title, one space belongs to the marker and the others to what follows.
      if (!title) suffix = heading[2].slice(1) + suffix;
      return withSource(node("heading", { level: heading[1].length, optional: suffix, format }, inline(title, format, context)), raw, format, lead, trail);
    }
  } else {
    const heading = /^(\*{1,6})[ \t]+([\s\S]*)$/.exec(body);
    if (heading) return withSource(node("heading", { level: heading[1].length, format }, inline(heading[2], format, context)), raw, format, lead, trail);
  }
  // A standalone thematic break is an opaque selectable object. Keep this
  // after heading recognition so `Title\n---` remains a setext heading.
  if ((format === "markdown" || format === "quarto") && /^(?: {0,3}(?:-[ \t]*){3,}| {0,3}(?:\*[ \t]*){3,}| {0,3}(?:_[ \t]*){3,})$/.test(body)) {
    return node("raw_block", { value: raw, format });
  }
  if (format === "quarto" && /^\. \. \.$/.test(body)) return node("raw_block", { value: raw, format });
  const displayMath = format === "quarto"
    ? /^(\$\$[\s\S]*?\$\$)(?:[ \t]*(\{#[^{}\s]+\}))?$/.exec(body)
    : /^\$\$[\s\S]*\$\$$/.test(body) ? [body, body, ""] : null;
  if (displayMath) {
    const wrapped = displayMath[1];
    const value = wrapped.slice(2, -2).replace(/^\r?\n|\r?\n$/g, "");
    return withSource(node("math_display", { value, originalValue: value, label: displayMath[2]?.slice(2, -1) || "", format }), raw, format, lead, trail);
  }
  const listOuterTrail = format === "markdown" || format === "quarto" ? listTrail(raw, true) : trail;
  const listBody = raw.slice(lead.length, raw.length - listOuterTrail.length || raw.length);
  const listRows = listBody.split(/\r?\n/);
  const legacyItems = format === "org" ? listRows.map(row => /^([-+])(\s+)(.*)$/.exec(row)) : null;
  if (format !== "org" && listRows.every(row => !/^[ \t]/.test(row)) && validMarkdownListRows(listRows) || format === "org" && legacyItems?.every(Boolean)) {
    const items = listRows.map((row, index) => {
      const marker = format === "org" ? { marker: legacyItems[index][1] + legacyItems[index][2], text: legacyItems[index][3], ordered: false } : markdownListMarker(row);
      const fragment = format === "quarto" ? /[ \t]+\{\.fragment\}[ \t]*$/.exec(marker.text) : null;
      const itemBody = fragment ? marker.text.slice(0, -fragment[0].length) : marker.text;
      return node("list_item", { raw: marker.marker, trailing: fragment?.[0] || "" }, [node("paragraph", { raw: itemBody }, inline(itemBody, format, context))]);
    });
    const ordered = format !== "org" && markdownListMarker(listRows[0]).ordered;
    return withSource(node(ordered ? "ordered_list" : "bullet_list", { format }, items), raw, format, lead, listOuterTrail);
  }
  // An indented first row is lead whitespace, not a nested child: decline.
  const nestedList = /[ \t]$/.test(lead) ? null : parseNestedList(listBody, format, text => inline(text, format, context));
  if (nestedList) return withSource(nestedList, raw, format, lead, listOuterTrail);
  // Blockquotes, tables, references, link syntax, inline images and code remain
  // literal text because their source structures are not represented by schema.
  return withSource(node("paragraph", { format }, inline(body, format, context)), raw, format, lead, trail);
}

function parseBlockList(source, format, context) {
  const kinds = [];
  const blocks = splitBlocks(source, format, kinds)
    .map((raw, index) => parseBlock(raw, format, context, kinds[index]))
    .filter(Boolean);
  return attachTableCaptions(blocks, format, context);
}

function attachTableCaptions(blocks, format, context) {
  if (format !== "markdown" && format !== "quarto") return blocks;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.type !== "paragraph" || typeof block.attrs?.raw !== "string") continue;
    const raw = block.attrs.raw;
    const leading = block.attrs.leading || "";
    const trailing = block.attrs.trailing || "";
    const body = raw.slice(leading.length, raw.length - trailing.length);
    const caption = /^(Table:[ \t]*|:[ \t]+)([\s\S]*?)([ \t]+\{[^{}\r\n]*\})?$/.exec(body);
    if (!caption || !caption[2].trim()) continue;
    if (caption[3] && !validCaptionAttributes(caption[3].trim())) continue;
    const beforeTable = blocks[index - 1]?.type === "table";
    const afterTable = blocks[index + 1]?.type === "table";
    const attached = caption[1].startsWith("Table:") ? beforeTable || afterTable : beforeTable;
    if (!attached) continue;
    block.attrs.leading = leading + caption[1];
    block.attrs.trailing = (caption[3] || "") + trailing;
    block.content = inline(caption[2], format, context);
    block.attrs.original = fingerprint(block);
  }
  return blocks;
}

export function parseMarkdown(source, format = "markdown", inlineOwnership = null) {
  if (!["markdown", "quarto", "org"].includes(format)) throw new Error(`Unsupported format ${format}`);
  let prefix = "";
  let body = source;
  if (format !== "org") {
    const frontmatter = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
    if (frontmatter && frontmatter.index === 0) {
      prefix = frontmatter[0];
      body = source.slice(prefix.length);
    } else if (format === "markdown" || format === "quarto") {
      prefix = pandocPercentTitleBlock(source);
      body = source.slice(prefix.length);
    }
  }
  const leading = body.match(/^(?:[ \t]*\r?\n)+/)?.[0] || "";
  prefix += leading;
  body = body.slice(leading.length);
  const blockKinds = [];
  const rawBlocks = splitBlocks(body, format, blockKinds);
  const referenceDefinitions = new Map();
  if (format === "markdown" || format === "quarto") {
    for (let index = 0; index < rawBlocks.length; index++) {
      if (blockKinds[index] === "indented-code") continue;
      const raw = rawBlocks[index];
      const definition = parseReferenceDefinition(raw.trim());
      const key = definition && normalizeReferenceLabel(definition.label);
      if (definition && !referenceDefinitions.has(key)) referenceDefinitions.set(key, definition);
    }
  }
  const context = { cellIndex: 0, referenceDefinitions,
    exampleLabels: exampleLabels(rawBlocks.filter((_raw, index) => blockKinds[index] === "normal")) };
  if (inlineOwnership) context.inlineOwnership = inlineOwnership;
  const blocks = attachTableCaptions(
    parseWithHeadings(rawBlocks, context, (raw, index) => parseBlock(raw, format, context, blockKinds[index])).filter(Boolean),
    format, context,
  );
  const title = findMetadataTitle(source, format);
  const visibleText = block => (block.content || []).map(item => item.type === "text" ? item.text : item.attrs?.value || "").join("");
  if (title?.value.trim() && !(blocks[0]?.type === "heading" && blocks[0].attrs.level === 1 && visibleText(blocks[0]).trim() === title.value.trim())) {
    blocks.unshift(node("metadata_title", { format, originalValue: title.value }, inline(title.value, format, { ...context, plainLatex: true })));
  }
  if (format === "markdown" || format === "quarto") {
    for (const [fieldIndex, field] of (format === "quarto" ? quartoMetadata(source) : markdownMetadataFields(source)).entries()) {
      const content = field.value ? [{ type: "text", text: field.value }] : [];
      blocks.splice(blocks[0]?.type === "metadata_title" ? 1 + fieldIndex : fieldIndex, 0,
        node("metadata_field", { format, originalValue: field.value, fieldIndex, kind: field.kind }, content));
    }
  }
  if (!blocks.length) { prefix += body; blocks.push(node("paragraph")); }
  const doc = node("doc", { prefix, suffix: "", source, original: null, format }, blocks);
  doc.attrs.original = fingerprint(doc);
  return doc;
}

function applyInlineMark(result, mark, format) {
  const strong = mark.type === "strong";
  if (mark.type === "superscript" && (!mark.attrs?.sourceOpen || mark.attrs.sourceOpen === "^")) return `^${result.replaceAll(" ", "\\ ")}^`;
  if (mark.type === "subscript" && (!mark.attrs?.sourceOpen || mark.attrs.sourceOpen === "~")) return `~${result.replaceAll(" ", "\\ ")}~`;
  if (mark.attrs?.sourceOpen) return mark.attrs.sourceOpen + result + (mark.attrs.sourceClose ?? mark.attrs.sourceOpen);
  if (mark.type === "strike") return `~~${result}~~`;
  if (mark.type === "span") return `[${result}]{${mark.attrs?.attributes || ""}}`;
  if (mark.type === "link") return `[${result}](${mark.attrs?.destination || ""}${mark.attrs?.title ? ` "${mark.attrs.title}"` : ""})`;
  if (format === "org") return `${strong ? "*" : "/"}${result}${strong ? "*" : "/"}`;
  return `${strong ? "**" : "*"}${result}${strong ? "**" : "*"}`;
}

// Text nodes contain decoded prose. Encode wikilink separators here, once,
// before either native-wrapper serialization path adds its delimiters.
function nativeLabelText(value) {
  return (value.marks || []).some(mark => mark.type === "link" && mark.attrs?.sourceOpen?.startsWith("[["))
    ? value.text.replace(/[\\|\[\]]/g, char => "\\" + char) : value.text;
}

function inlineChildrenOut(values, format) {
  const orderedMarks = (values || []).some(value => value.type === "text" && (value.marks || []).some(mark =>
    mark.attrs?.sourceId != null || mark.attrs?.sourceOrder != null));
  if (!orderedMarks) return (values || []).map(value => {
    if (value.type !== "text") return inlineOut(value, format);
    return (value.marks || []).reduce((result, mark) => applyInlineMark(result, mark, format), nativeLabelText(value));
  }).join("");
  let result = "", active = [];
  const closeTo = count => { while (active.length > count) result += active.pop().close; };
  const wrappers = value => (value.marks || []).map((mark, index) => {
    const defaultDelimiter = mark.type === "strong" ? (format === "org" ? "*" : "**") : (format === "org" ? "/" : "*");
    const shortcutLabel = mark.type === "link" && /^markdown-shortcut:/.test(mark.attrs?.sourceId || "")
      ? mark.attrs.sourceId.slice("markdown-shortcut:".length) : null;
    return {
      type: mark.type,
      open: mark.attrs?.sourceOpen || defaultDelimiter,
      close: shortcutLabel != null && value.text !== shortcutLabel
        ? `][${shortcutLabel}]`
        : mark.attrs?.sourceClose || defaultDelimiter,
      id: mark.attrs?.sourceId ?? null,
      order: mark.attrs?.sourceOrder ?? index,
    };
  }).sort((a, b) => a.order - b.order);
  const sameWrapper = (left, right) => left.id != null || right.id != null
    ? left.id != null && left.id === right.id
    : left.type === right.type && left.open === right.open && left.close === right.close;
  for (let index = 0; index < values.length;) {
    const value = values[index];
    if (value.type === "text") {
      if ((value.marks || []).some(mark => !mark.attrs?.sourceOpen && !["strong", "em", "em_nested"].includes(mark.type))) {
        closeTo(0);
        let rendered = nativeLabelText(value);
        for (const mark of value.marks || []) rendered = applyInlineMark(rendered, mark, format);
        result += rendered;
        index++;
        continue;
      }
      const desired = wrappers(value);
      let common = 0;
      while (common < active.length && common < desired.length && sameWrapper(active[common], desired[common])) common++;
      closeTo(common);
      for (let mark = common; mark < desired.length; mark++) {
        result += desired[mark].open;
        active.push(desired[mark]);
      }
      result += nativeLabelText(value);
      index++;
    } else {
      closeTo(0);
      result += inlineOut(value, format);
      index++;
    }
  }
  closeTo(0);
  return result;
}

function inlineOut(value, format) {
  if (value.type === "citation") return value.attrs.raw?.startsWith("@{") ? `@{${value.attrs.value}}` : `@${value.attrs.value}`;
  if (value.type === "raw_inline") return value.attrs.value;
  if (value.type === "hard_break") return value.attrs.raw;
  if (value.type === "literal") return value.attrs.raw || value.attrs.value;
  if (value.type === "text") {
    return inlineChildrenOut([value], format);
  }
  if (value.type === "math_inline") return `$${value.attrs.value}$`;
  if (value.type === "math_display") return `$$${value.attrs.value}$$`;
  return inlineChildrenOut(value.content || [], format);
}

function preserveUnchangedInlineSource(value, format, rendered) {
  const attrs = value.attrs || {};
  if (!(attrs.raw?.includes("\\") || /&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]*);/.test(attrs.raw || "")) ||
      (format !== "markdown" && format !== "quarto")) return rendered;
  const leading = String(attrs.leading || ""), trailing = String(attrs.trailing || "");
  const from = leading.length, to = attrs.raw.length - trailing.length;
  if (to < from) return rendered;
  const raw = attrs.raw.slice(from, to);
  // This parse knows no headings or definitions, so the references that the block still holds tell it which ones are
  // objects. An object whose source has escapes is one character here, so that they are not taken for those of text.
  const kept = [...new Set((value.content || []).map(item => item.type === "raw_inline" ? item.attrs.value : ""))]
    .filter(source => decodeMarkdownInline(source) !== source).slice(0, 32);
  const out = items => inlineChildrenOut(items.map(item => {
    const at = item.type === "raw_inline" ? kept.indexOf(item.attrs.value) : -1;
    return at < 0 ? item : { ...item, attrs: { ...item.attrs, value: String.fromCharCode(ATOM_PLACE + at) } };
  }), format);
  const original = out(inline(raw, format, { kept }));
  const mapping = markdownTextSourceOffsets(raw, original, 0, false, true, kept);
  if (!mapping || mapping.end !== raw.length) return rendered;
  if (kept.length) rendered = out(value.content);

  let prefix = 0;
  while (prefix < original.length && prefix < rendered.length && original[prefix] === rendered[prefix]) prefix++;
  while (prefix > 0 && mapping.offsets[prefix] == null) prefix--;
  let suffix = 0;
  while (suffix < original.length - prefix && suffix < rendered.length - prefix &&
         original[original.length - 1 - suffix] === rendered[rendered.length - 1 - suffix]) suffix++;
  let oldEnd = original.length - suffix, newEnd = rendered.length - suffix;
  while (oldEnd < original.length && mapping.offsets[oldEnd] == null) { oldEnd++; newEnd++; }

  return raw.slice(0, mapping.offsets[prefix]) +
    rendered.slice(prefix, newEnd).replace(/[\ufdd0-\ufdef]/g, place => kept[place.charCodeAt(0) - ATOM_PLACE] ?? place) +
    raw.slice(mapping.offsets[oldEnd]);
}

function paragraphOut(paragraph, format) {
  return restoreParagraphStart(paragraph, preserveUnchangedInlineSource(paragraph, format, inlineChildrenOut(paragraph.content || [], format)), format);
}

function renderBlock(value, format) {
  const attrs = value.attrs || {};
  if (value.type === "math_display" && attrs.raw && attrs.originalValue != null) {
    if (attrs.value === attrs.originalValue) return attrs.raw;
    const open = attrs.raw.indexOf("$$");
    const close = attrs.raw.lastIndexOf("$$");
    if (open >= 0 && close > open) {
      const inner = attrs.raw.slice(open + 2, close);
      const leading = /^(?:\r?\n)/.exec(inner)?.[0] || "";
      const trailing = /(?:\r?\n)$/.exec(inner)?.[0] || "";
      const keepTrailing = trailing && (inner.length > leading.length || !leading);
      const replacement = leading + attrs.value + (keepTrailing ? trailing : "");
      return attrs.raw.slice(0, open + 2) + replacement + attrs.raw.slice(close);
    }
    return attrs.raw;
  }
  if (attrs.raw && attrs.original === fingerprint(value)) return attrs.raw;
  if (value.type === "container" && attrs.environment === "markdown-description-list") {
    return serializeMarkdownDefinitionList(value, format, paragraph => paragraphOut(paragraph, format));
  }
  if (value.type === "container" && attrs.environment?.startsWith("callout-")) {
    return serializeQuartoCallout(value, { renderInline: child => inlineOut(child, format), renderBlock });
  }
  if (value.type === "container" && attrs.environment?.startsWith("quarto-")) {
    return serializeQuartoDiv(value, renderBlock);
  }
  if (value.type === "container" && attrs.environment === "markdown-div") {
    return serializeMarkdownDiv(value, renderBlock);
  }
  if (value.type === "container" && attrs.environment === "native-div") {
    return serializeNativeDiv(value, renderBlock);
  }
  const children = value.content || [];
  let rendered;
  if (value.type === "raw_block") {
    const raw = String(attrs.value ?? "");
    const caption = format === "quarto" ? quartoCaption(raw) : null;
    const paragraph = value?.firstChild ?? value?.content?.[0];
    const captionText = paragraph?.textContent ?? (paragraph?.content ?? []).map(child => child.text || "").join("");
    if (caption && paragraph?.attrs?.raw === caption.value && captionText !== caption.value) {
      const updated = replaceQuartoCaption(raw, captionText);
      if (updated != null) return updated;
    }
    return raw;
  }
  if (value.type === "blockquote") return serializeBlockquote(
    value,
    children => inlineChildrenOut(children, format),
    child => renderBlock(child, format),
  );
  if (value.type === "quarto_cell") return renderQuartoCell(value);
  if (value.type === "table") return serializeTable(value, format, { serializeInline: item => inlineOut(item, format) }) ?? attrs.raw ?? "";
  if (value.type === "heading") {
    const body = (attrs.raw || "").trim();
    if ((format === "markdown" || format === "quarto") && attrs.command === "setext") {
      const titleEnd = body.search(/\r?\n/);
      if (titleEnd < 0) return attrs.raw || "";
      const rawTitle = body.slice(0, titleEnd);
      const inline = inlineChildrenOut(children, format);
      const preserved = preserveUnchangedInlineSource({ attrs: { raw: rawTitle }, content: children }, format, inline);
      rendered = `${preserved}${body.slice(titleEnd)}`;
    } else {
      const syntax = format === "org"
        ? /^(\*{1,6})([ \t]+)/.exec(body)
        : /^(#{1,6})([ \t]+)[\s\S]*$/.exec(body);
      const marker = format === "org" ? "*".repeat(attrs.level || 1) : "#".repeat(attrs.level || 1);
      const separator = syntax?.[2] || " ";
      const inline = inlineChildrenOut(children, format);
      const rawBody = syntax ? body.slice(syntax[1].length + syntax[2].length, format === "org" ? undefined : body.length - (attrs.optional || "").length) : "";
      const preserved = rawBody ? preserveUnchangedInlineSource({ attrs: { raw: rawBody }, content: children }, format, inline) : inline;
      rendered = `${marker}${separator}${preserved}${format === "org" ? "" : (attrs.optional || "")}`;
    }
  }
  else if (value.type === "paragraph") rendered = paragraphOut(value, format);
  else if (value.type === "figure") {
    const caption = inlineChildrenOut(children[0]?.content || [], format);
    rendered = `![${caption}](${attrs.src}${attrs.options || ""})${attrs.graphicsOptions || ""}`;
  } else if (value.type === "math_display") rendered = `$$\n${attrs.value}\n$$`;
  else if ((value.type === "ordered_list" || value.type === "bullet_list") &&
      children.some(item => item.content?.length > 1 && item.content[1]?.type === "table") &&
      (format === "markdown" || format === "quarto")) {
    const newline = attrs.raw?.includes("\r\n") ? "\r\n" : "\n";
    rendered = children.map(item => {
      const marker = item.attrs?.raw || "- ";
      const first = item.content?.[0];
      let row = marker + (first ? paragraphOut(first, format) : "");
      for (const block of (item.content || []).slice(1)) {
        row += (item.attrs?.blockSeparator || newline) + renderBlock(block, format);
      }
      return row + (item.attrs?.trailing || "");
    }).join(newline);
  }
  else if ((value.type === "ordered_list" || value.type === "bullet_list") && needsNestedRender(value) && (format === "markdown" || format === "quarto")) {
    const newline = attrs.raw?.includes("\r\n") ? "\r\n" : "\n";
    rendered = renderNestedList(value, {
      format, newline, inline: content => inlineChildrenOut(content, format), renderBlock: child => renderBlock(child, format),
    }).join(newline);
  }
  else if (value.type === "ordered_list" || value.type === "bullet_list") {
    const nativeMarkers = (attrs.raw || "").split(/\r?\n/).map(line => markdownListMarker(line)?.marker).filter(Boolean);
    const markers = [];
    rendered = children.map((item, index) => {
      const marker = index < nativeMarkers.length ? item.attrs?.raw || nativeMarkers[index]
        : value.type === "ordered_list" ? nextMarkdownListMarker(markers) : markers.at(-1) || "- ";
      markers.push(marker);
      const body = (item.content || []).map(block => paragraphOut(block, format)).join("\n");
      return `${marker}${body}${item.attrs?.trailing || ""}`;
    }).join(attrs.raw?.includes("\r\n") ? "\r\n" : "\n");
  } else rendered = children.map(child => renderBlock(child, format)).join("\n\n");
  // The schema keeps no `trailing` for a list. As in parseBlock, spaces at the end of its last row belong to that item.
  const rows = ["bullet_list", "ordered_list"].includes(value.type) && (format === "markdown" || format === "quarto") &&
    !children.some(item => item.content?.[1]?.type === "table");
  const trailing = attrs.trailing ?? (rows && attrs.raw ? listTrail(attrs.raw, true) : attrs.raw?.match(/\s*$/)?.[0] ?? "");
  return `${attrs.leading ?? attrs.raw?.match(/^\s*/)?.[0] ?? ""}${rendered}${trailing}`;
}

export function serializeMarkdown(doc, format = doc.attrs?.format || "markdown") {
  if (!["markdown", "quarto", "org"].includes(format)) throw new Error(`Unsupported format ${format}`);
  const attrs = doc.attrs || {};
  if (attrs.source != null && attrs.original === fingerprint(doc)) return attrs.source;
  const metadata = (doc.content || []).find(block => block.type === "metadata_title");
  let prefix = attrs.prefix || "";
  if (metadata) {
    const value = inlineChildrenOut(metadata.content || [], format);
    prefix = replaceMetadataTitle(prefix, format, value, metadata.attrs.originalValue);
    if (prefix == null) throw new Error("Cannot safely update metadata title");
  }
  if (format === "markdown" || format === "quarto") {
    const fields = (doc.content || []).filter(block => block.type === "metadata_field");
    for (const field of fields.slice().sort((a, b) => b.attrs.fieldIndex - a.attrs.fieldIndex)) {
      const value = (field.content || []).map(item => item.type === "text" ? item.text : "").join("");
      if (value !== field.attrs.originalValue) {
        const original = (format === "quarto" ? quartoMetadata(prefix) : markdownMetadataFields(prefix))[field.attrs.fieldIndex];
        prefix = replaceQuartoMetadata(prefix, original, value);
        if (prefix == null) throw new Error("Cannot safely update Quarto metadata");
      }
    }
  }
  const blocks = (doc.content || []).filter(block => block.type !== "metadata_title" && block.type !== "metadata_field");
  const body = joinBlocks(renderBlock, blocks, format, attrs.source?.includes("\r\n") ? "\r\n" : "\n");
  return `${prefix}${body}${attrs.suffix || ""}`;
}
