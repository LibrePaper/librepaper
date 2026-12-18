import { latexEnvironment } from "../prosemirror-shared/advanced.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

// subfig's \subfloat[list entry][sub-caption]{graphic}. A single option is the
// visible caption (and the list entry). With two, the second is the visible
// caption and the first only feeds the list of figures, so it stays exact
// source. An empty visible option prints just the panel label and keeps an empty
// caption, so text can be typed there. Without options there is no caption.
// Anything unknown in or between the panels is declined here; the figure then falls
// back to the generic figure, where only the main caption is editable, or to source.

const trailingLabel = /\\label\s*\{[^{}]*\}\s*$/;
const panelResidual = /^(?:\s|\\centering(?![A-Za-z@])|\\label\s*\{[^{}]*\})*$/;
const separator = /^(?:\\(?:hfill|quad|qquad|centering)(?![A-Za-z@])|\\\\|\\label\s*\{[^{}]*\})/;

function skipSpace(source, at, end) {
  while (at < end && /\s/.test(source[at])) at++;
  return at;
}

// TeX ends a bracketed argument at the first ] outside braces, so [ does not nest.
function bracketEnd(source, at, end) {
  let depth = 0;
  for (let index = at + 1; index < end; index++) {
    const char = source[index];
    if (char === "\\") { index++; continue; }
    if (char === "{") depth++;
    else if (char === "}" && --depth < 0) return null;
    else if (char === "]" && depth === 0) return index + 1;
  }
  return null;
}

function visibleCaption(source, from, to) {
  const label = trailingLabel.exec(source.slice(from, to));
  return { from, to: label ? to - label[0].length : to };
}

// `at` is just after \subfloat. Returns its options and body as inner ranges.
function panelArguments(source, at, end) {
  const options = [];
  at = skipSpace(source, at, end);
  while (source[at] === "[" && options.length < 2) {
    const close = bracketEnd(source, at, end);
    if (close == null) return null;
    options.push({ from: at + 1, to: close - 1 });
    at = skipSpace(source, close, end);
  }
  const close = source[at] === "{" ? balancedGroupEnd(source, at, "{", "}") : null;
  return close == null || close > end ? null : { options, body: { from: at + 1, to: close - 1 } };
}

/**
 * What a caption edit must leave alone in each \subfloat: the number of options,
 * the list entry and the body. A ] exposed in a caption ends the option early and
 * changes one of them. `source` must have its comments projected out.
 */
export function subfloatPanels(source) {
  return Array.from(source.matchAll(/\\subfloat(?![A-Za-z@])/g), match => {
    const panel = panelArguments(source, match.index + match[0].length, source.length);
    if (!panel) return null;
    const { options, body } = panel;
    return [options.length, options.length > 1 ? source.slice(options[0].from, options[0].to) : "", source.slice(body.from, body.to)];
  });
}

// Returns the panel's graphic, its visible caption range (if any) and the
// position after its body, or null when unrecognised.
function parsePanel(source, at, end, graphicSpan) {
  const panel = panelArguments(source, at, end);
  if (!panel) return null;
  const { options, body } = panel;
  // An option that swallowed structure (an unterminated panel) is not a caption.
  if (options.some(option => /\\(?:subfloat|includegraphics|begin|end|caption)(?![A-Za-z@])/.test(source.slice(option.from, option.to)))) return null;
  const graphic = graphicSpan(source, body.from, body.to);
  if (!graphic || graphic.to > body.to) return null;
  const residual = source.slice(body.from, graphic.from) + source.slice(graphic.to, body.to);
  if (!panelResidual.test(residual)) return null;
  const visible = options.at(-1);
  return { image: graphic, range: visible ? visibleCaption(source, visible.from, visible.to) : null, to: body.to + 1 };
}

/**
 * @param {string} source Native figure, including boundary whitespace.
 * @param {{caption: Function, graphicSpan: Function, makeFigure: Function, parseInline: (value: string) => any[]}} helpers
 *   Figure helpers, passed in so this module does not import latex-figure-layouts.js.
 */
export function parseSubfloatFigure(source, { caption, graphicSpan, makeFigure, parseInline }) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || !/^figure\*?$/.test(range.environment) || source.slice(range.end).trim()) return null;
  const end = range.closeStart;
  let at = range.openEnd;
  if (source[at] === "[") {
    at = bracketEnd(source, at, end);
    if (at == null) return null;
  }
  const panels = [], captions = [];
  let main = null;
  while (true) {
    at = skipSpace(source, at, end);
    if (at >= end) break;
    if (source.startsWith("\\subfloat", at) && !/[A-Za-z@]/.test(source[at + 9] || "")) {
      const item = parsePanel(source, at + 9, end, graphicSpan);
      if (!item) return null;
      panels.push(item);
      if (item.range) captions.push(item.range);
      at = item.to;
      continue;
    }
    if (source.startsWith("\\caption", at) && !/[A-Za-z@*]/.test(source[at + 8] || "")) {
      if (main) return null;
      const found = caption(source, "caption", at, end);
      if (!found || found.commandFrom !== at || found.commandTo > end) return null;
      main = { from: found.from, to: found.to };
      captions.push(main);
      at = found.commandTo;
      continue;
    }
    const token = separator.exec(source.slice(at, end));
    if (!token) return null;
    at += token[0].length;
  }
  if (!main || !panels.length) return null;
  // A panel is as wide as its graphic, so relative widths size the columns.
  const widths = panels.map(item => item.image.width);
  const columns = panels.length > 1 && widths.every(width => width.endsWith("%"));
  return makeFigure(source, "subfloat", captions, panels.map(item => item.image.src), parseInline,
    range.environment, columns ? widths : [], widths.map(width => columns ? "100%" : width || "100%"));
}
