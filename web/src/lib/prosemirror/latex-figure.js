import { latexEnvironment } from "../prosemirror-shared/advanced.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

/**
 * A figure with no \includegraphics is drawn by hand. Its body is the content
 * before one \caption, so it becomes two paragraphs whose raw slices partition
 * the body exactly. Returns null for anything else, which keeps the source.
 */
export function parseLatexDrawnFigure(source, parseInline) {
  if (!/^\s*\\begin\{figure\}/.test(source)) return null;
  const leading = source.match(/^\s*/)[0].length;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "figure" || source.slice(range.end).trim()) return null;
  // An unescaped % comments out native source, so the figure stays raw.
  if (/(?:^|[^\\])(?:\\\\)*%/.test(source.slice(leading, range.end))) return null;
  const bodyEnd = range.closeStart;
  // Match containerRange: a placement must follow \begin{figure} immediately.
  let bodyStart = range.openEnd;
  if (source[bodyStart] === "[") {
    bodyStart = balancedGroupEnd(source, bodyStart, "[", "]");
    if (bodyStart == null || bodyStart > bodyEnd) return null;
  } else if (/^\s*\[/.test(source.slice(bodyStart, bodyEnd))) return null;
  const body = source.slice(bodyStart, bodyEnd);
  if (/\\includegraphics\b|\\begin\b/.test(body)) return null;
  const captions = [...body.matchAll(/\\caption(?![A-Za-z@])/g)];
  if (captions.length !== 1) return null;
  const captionStart = bodyStart + captions[0].index;
  if (/\\label\b/.test(source.slice(bodyStart, captionStart))) return null;

  // The caption is `\caption[short]{text}`; its closing brace starts the trailing slice.
  let at = captionStart + "\\caption".length;
  if (source[at] === "[") {
    at = balancedGroupEnd(source, at, "[", "]");
    if (at == null || at > bodyEnd) return null;
  }
  while (/\s/.test(source[at] || "") && at < bodyEnd) at++;
  if (source[at] !== "{") return null;
  const captionEnd = balancedGroupEnd(source, at, "{", "}");
  if (captionEnd == null || captionEnd > bodyEnd) return null;
  if (!/^(?:\s*\\label\s*\{[^{}]*\})*\s*$/.test(source.slice(captionEnd, bodyEnd))) return null;

  // Leading whitespace, an optional \centering and its spacing belong to the content lead.
  const contentRaw = source.slice(bodyStart, captionStart);
  const contentLead = /^\s*(?:\\centering(?![A-Za-z@])\s*)?/.exec(contentRaw)[0];
  const rest = contentRaw.slice(contentLead.length);
  const contentTrail = /\s*$/.exec(rest)[0];
  const middle = rest.slice(0, rest.length - contentTrail.length);
  if (/\r?\n[ \t]*\r?\n/.test(middle)) return null;

  const captionText = source.slice(at + 1, captionEnd - 1);
  const contentChild = {
    type: "paragraph",
    attrs: { raw: contentRaw, leading: contentLead, trailing: contentTrail },
    content: middle ? parseInline(middle) : [],
  };
  const captionChild = {
    type: "paragraph",
    attrs: { raw: source.slice(captionStart, bodyEnd), leading: source.slice(captionStart, at + 1), trailing: source.slice(captionEnd - 1, bodyEnd) },
    content: captionText ? parseInline(captionText) : [],
  };
  return {
    type: "container",
    attrs: { environment: "figure", titleMode: "none", raw: source, format: "latex", bodyStart, bodyEnd },
    content: [contentChild, captionChild],
  };
}

/** Parse a simple figure's main and subfigure captions as ordered source spans. */
export function parseLatexSubfigureCaptions(source) {
  if (typeof source !== "string" || !/\\begin\{subfigure\}/.test(source) ||
      /(?:^|[^\\])(?:\\\\)*%/.test(source)) return null;
  const mainMatches = [...source.matchAll(/\\caption(?![A-Za-z@])/g)];
  const subfigureRanges = [...source.matchAll(/\\begin\{subfigure\}(?:\[[^\]]*\])?(?:\{[^{}]*\})?([\s\S]*?)\\end\{subfigure\}/g)]
    .map(match => ({ from: match.index, to: match.index + match[0].length }));
  const subMatches = [...source.matchAll(/\\subcaption(?![A-Za-z@])/g)];
  if (mainMatches.length !== 1 || !subfigureRanges.length || !subMatches.length ||
      subMatches.some(match => !subfigureRanges.some(range => match.index >= range.from && match.index < range.to))) return null;

  const parseCaption = (match, command) => {
    let at = match.index + command.length;
    if (source[at] === "[") {
      at = balancedGroupEnd(source, at, "[", "]");
      if (at == null) return null;
    }
    while (/\s/.test(source[at] || "")) at++;
    if (source[at] !== "{") return null;
    const end = balancedGroupEnd(source, at, "{", "}");
    if (end == null) return null;
    return { from: at + 1, to: end - 1, value: source.slice(at + 1, end - 1) };
  };
  const main = parseCaption(mainMatches[0], "\\caption");
  const subcaptions = subMatches.map(match => parseCaption(match, "\\subcaption"));
  if (!main || subcaptions.some(caption => !caption || /\\label\s*\{/.test(caption.value)) || /\\label\s*\{/.test(main.value)) return null;
  return [main, ...subcaptions].sort((a, b) => a.from - b.from);
}

export function figureNoteRange(source) {
  const head = /\\par\s*\\smallskip\s*(\{\\footnotesize\s+)/.exec(source);
  if (!head) return null;
  const from = head.index + head[0].length;
  const end = balancedGroupEnd(source, from - head[1].length, "{", "}");
  if (!end || !/^\s*\\end\{figure\*?\}\s*$/.test(source.slice(end))) return null;
  return { from, to: end - 1 };
}
