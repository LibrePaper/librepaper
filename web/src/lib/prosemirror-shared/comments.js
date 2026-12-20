import { typstLinks } from "./inline-scanner.js";

const lineEnd = (source, from) => {
  const end = source.indexOf("\n", from);
  return end < 0 ? source.length : end + 1;
};
const lineStart = (source, offset) => source.lastIndexOf("\n", offset - 1) + 1;
const escaped = (source, at) => {
  let count = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) count++;
  return count % 2 === 1;
};
const TICK = String.fromCharCode(96);

// Hide only a standalone, simple false conditional. Any nested conditional or
// else branch is left intact so the editor never guesses which branch matters.
function latexFalseCommentEnd(source, start) {
  const firstEnd = lineEnd(source, start);
  const firstLine = source.slice(start, firstEnd).replace(/\r?\n$/, "");
  if (!/^[ \t]*\\iffalse\b[ \t]*(?:%.*)?$/.test(firstLine)) return null;
  for (let at = firstEnd; at < source.length;) {
    const end = lineEnd(source, at);
    const line = source.slice(at, end).replace(/\r?\n$/, "");
    let visibleEnd = line.length;
    for (let offset = 0; offset < line.length; offset++) {
      if (line[offset] === "%" && !escaped(line, offset)) { visibleEnd = offset; break; }
    }
    const visible = line.slice(0, visibleEnd);
    if (/^[ \t]*\\fi\b[ \t]*$/.test(visible)) return end;
    for (const match of visible.matchAll(/\\(?:if[A-Za-z@]*|else|fi)\b/g)) {
      if (!escaped(visible, match.index)) return null;
    }
    at = end;
  }
  return null;
}

function scanLatex(source) {
  const spans = [];
  let verbatim = null, urlDepth = 0;
  for (let i = 0; i < source.length;) {
    if (verbatim) {
      const end = source.indexOf("\\end{" + verbatim + "}", i);
      i = end < 0 ? source.length : end + verbatim.length + 6;
      verbatim = null;
      continue;
    }
    const env = source.startsWith("\\begin{", i) && /^\\begin\{(verbatim\*?|Verbatim\*?|lstlisting\*?|minted|alltt)\}/.exec(source.slice(i));
    if (env) { verbatim = env[1]; i += env[0].length; continue; }
    const verb = source.startsWith("\\verb", i) && /^\\verb\*?(.)/.exec(source.slice(i))
      || source.startsWith("\\lstinline", i) && /^\\lstinline\*?(?:\[[^\]]*\])?(.)/.exec(source.slice(i));
    if (verb) {
      const end = source.indexOf(verb[1], i + verb[0].length);
      i = end < 0 ? lineEnd(source, i) : end + 1;
      continue;
    }
    const mint = source.startsWith("\\mintinline", i) && /^\\mintinline(?:\[[^\]]*\])?\{[^}]*\}(.)/.exec(source.slice(i));
    if (mint) {
      const end = source.indexOf(mint[1] === "{" ? "}" : mint[1], i + mint[0].length);
      i = end < 0 ? lineEnd(source, i) : end + 1;
      continue;
    }
    if (source.startsWith("\\url{", i) || source.startsWith("\\path{", i)) {
      urlDepth++;
      i += source.startsWith("\\url{", i) ? 5 : 6;
      continue;
    }
    if (urlDepth) { if (source[i] === "}") urlDepth--; i++; continue; }
    if (i === 0 || source[i - 1] === "\n") {
      const end = latexFalseCommentEnd(source, i);
      if (end != null) { spans.push({ from: i, to: end }); i = end; continue; }
    }
    if (source[i] === "%" && !escaped(source, i)) {
      const start = lineStart(source, i);
      const from = /^\s*$/.test(source.slice(start, i)) ? start : i;
      spans.push({ from, to: lineEnd(source, i) });
      i = lineEnd(source, i);
      continue;
    }
    i++;
  }
  return spans;
}

function scanTypst(source) {
  const spans = [], lines = source.match(/[^\n]*\n|[^\n]+$/g) || [];
  let offset = 0, fence = null, quote = false, escapedChar = false, ticks = 0;
  let blockDepth = 0, blockStart = -1;
  for (const line of lines) {
    const marker = new RegExp("^\\s*(" + TICK + "{3,}|~{3,})").exec(line)?.[1];
    if (!blockDepth && !quote && !ticks && fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
      offset += line.length;
      continue;
    }
    if (!blockDepth && !quote && !ticks && marker) { fence = marker; offset += line.length; continue; }
    const newlineLength = line.endsWith("\r\n") ? 2 : line.endsWith("\n") ? 1 : 0;
    const contentEnd = offset + line.length - newlineLength;
    for (let i = 0; i < line.length - newlineLength; i++) {
      const ch = line[i], next = line[i + 1];
      if (ticks && ch.charCodeAt(0) !== 96) continue;
      if (escapedChar) { escapedChar = false; continue; }
      if (ch === "\\") { escapedChar = true; continue; }
      if (quote) { if (ch === '"') quote = false; continue; }
      if (!blockDepth && ch === '"') { quote = true; continue; }
      const linked = !blockDepth && !ticks && /^\/[/*]/.test(line.slice(i, i + 2)) && typstLinks(line).some(link => link.from < i && i < link.to);
      if (!linked && line.startsWith("/*", i)) { if (!blockDepth) blockStart = offset + i; blockDepth++; i++; continue; }
      if (blockDepth && line.startsWith("*/", i)) {
        blockDepth--;
        i++;
        if (!blockDepth) spans.push({ from: blockStart, to: offset + i + 1 });
        continue;
      }
      if (blockDepth) continue;
      if (ch.charCodeAt(0) === 96) {
        let count = 1;
        while (line.charCodeAt(i + count) === 96) count++;
        ticks = ticks === count ? 0 : ticks || count;
        i += count - 1;
        continue;
      }
      if (ticks) continue;
      if (ch === "/" && next === "/") {
        const prefix = line.slice(0, i);
        if (!linked) {
          const from = /^\s*$/.test(prefix) ? offset : offset + i;
          spans.push({ from, to: contentEnd });
          break;
        }
      }
    }
    offset += line.length;
  }
  if (blockDepth) spans.push({ from: blockStart, to: source.length });
  return spans;
}

function scanMarkdown(source) {
  const spans = [], lines = source.match(/[^\n]*\n|[^\n]+$/g) || [];
  let offset = 0, fence = null, ticks = 0, inIndentedCode = false, blankBefore = true, consumedUntil = 0;
  const frontmatter = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
  const protectedUntil = frontmatter?.index === 0 ? frontmatter[0].length : 0;
  for (const line of lines) {
    if (offset < protectedUntil) { offset += line.length; continue; }
    const resume = Math.max(0, consumedUntil - offset);
    if (resume >= line.length) { offset += line.length; continue; }
    const blank = !line.slice(resume).trim();
    const indented = !resume && /^(?: {4,}|\t)/.test(line) && !blank;
    const marker = !resume && new RegExp("^\\s*(" + TICK + "{3,}|~{3,})").exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
      offset += line.length;
      continue;
    }
    if (marker) { fence = marker; offset += line.length; continue; }
    if (inIndentedCode && (indented || blank) || indented && blankBefore) {
      inIndentedCode = true;
      blankBefore = blank;
      offset += line.length;
      continue;
    }
    inIndentedCode = false;
    blankBefore = blank;
    let i = resume;
    while (i < line.length) {
      if (line[i] === "\\") { i += 2; continue; }
      if (line.charCodeAt(i) === 96) {
        let count = 1;
        while (line.charCodeAt(i + count) === 96) count++;
        ticks = ticks === count ? 0 : ticks || count;
        i += count;
        continue;
      }
      if (!ticks && line.startsWith("<!--", i)) {
        const from = offset + i, close = source.indexOf("-->", from + 4);
        if (close < 0) { spans.push({ from, to: source.length }); return spans; }
        spans.push({ from, to: close + 3 });
        consumedUntil = close + 3;
        i = consumedUntil - offset;
        continue;
      }
      i++;
    }
    offset += line.length;
  }
  return spans;
}

function scanOrg(source) {
  const spans = [], lines = source.match(/[^\n]*\n|[^\n]+$/g) || [];
  let offset = 0, commentBlock = null, literal = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    const directive = /^#\+BEGIN_(COMMENT|SRC|EXAMPLE|VERBATIM)\b/i.exec(trimmed);
    if (commentBlock != null) {
      if (/^#\+END_COMMENT\b/i.test(trimmed)) { spans.push({ from: commentBlock, to: offset + line.length }); commentBlock = null; }
      offset += line.length;
      continue;
    }
    if (literal) {
      if (new RegExp("^#\\+END_" + literal + "\\b", "i").test(trimmed)) literal = null;
      offset += line.length;
      continue;
    }
    if (directive?.[1].toUpperCase() === "COMMENT") { commentBlock = offset; offset += line.length; continue; }
    if (directive) { literal = directive[1].toUpperCase(); offset += line.length; continue; }
    if (/^#(?:[ \t]|$)/.test(trimmed) && !/^#\+/.test(trimmed)) spans.push({ from: offset, to: offset + line.length });
    offset += line.length;
  }
  if (commentBlock != null) spans.push({ from: commentBlock, to: source.length });
  return spans;
}

function scanComments(source, format) {
  if (format === "latex") return scanLatex(source);
  if (format === "typst") return scanTypst(source);
  if (format === "markdown" || format === "quarto") return scanMarkdown(source);
  if (format === "org") return scanOrg(source);
  throw new Error("Unsupported format: " + format);
}

function normalizeSpans(spans) {
  const sorted = spans.filter(span => span.to > span.from).sort((a, b) => a.from - b.from || b.to - a.to);
  const result = [];
  for (const span of sorted) {
    const last = result.at(-1);
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else result.push({ from: span.from, to: span.to });
  }
  return result;
}

export function projectComments(source, format) {
  const spans = normalizeSpans(scanComments(source, format).map(span => {
    const start = lineStart(source, span.from);
    const end = lineEnd(source, span.to);
    if (source[span.to - 1] !== "\n" && !source.slice(start, span.from).trim() && !source.slice(span.to, end).trim()) {
      return { from: start, to: end };
    }
    return span;
  }));
  let text = "", sourceAt = 0;
  const projectedSpans = [];
  for (const span of spans) {
    text += source.slice(sourceAt, span.from);
    projectedSpans.push({ ...span, at: text.length });
    sourceAt = span.to;
  }
  text += source.slice(sourceAt);
  return { text, spans: projectedSpans };
}
