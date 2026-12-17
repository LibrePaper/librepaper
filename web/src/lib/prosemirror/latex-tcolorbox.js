import { latexCodeEnvironmentPattern, latexEnvironment } from "./advanced.js";

/**
 * End offset of a tcolorbox option list starting with "[" at `start`.
 * Brackets inside braces (for example `title={a]b}`) do not close the list.
 */
export function tcolorboxOptionsEnd(source, start) {
  if (source[start] !== "[") return null;
  let brackets = 0, braces = 0;
  for (let at = start; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") { at++; continue; }
    if (char === "{") braces++;
    else if (char === "}") { if (--braces < 0) return null; }
    else if (braces === 0 && char === "[") brackets++;
    else if (braces === 0 && char === "]" && --brackets === 0) return at + 1;
  }
  return null;
}

/**
 * Parse a whole `\begin{tcolorbox}[options] ... \end{tcolorbox}` as a container
 * whose body is ordinary blocks. The options stay in the native wrapper as
 * source; only a literal `title={...}` is shown in the container header.
 * Unterminated, unbalanced or `\tcblower` forms keep their exact source.
 */
export function parseLatexTcolorbox(source, parseBlocks) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  if (!/^\\begin\{tcolorbox\}/.test(source.slice(leading))) return null;
  const raw = { type: "raw_block", attrs: { value: source, format: "latex" } };
  const range = latexEnvironment(source, leading);
  if (!range || source.slice(range.end).trim()) return raw;
  let at = range.openEnd, options = "";
  // LaTeX reads options after whitespace as options, but this draft would treat
  // them as body text, so keep the source. Comments are projected out before
  // parsing, so a `% ...` line never reaches this check.
  if (/^\s+\[/.test(source.slice(at, range.closeStart))) return raw;
  if (source[at] === "[") {
    const end = tcolorboxOptionsEnd(source, at);
    if (end == null || end > range.closeStart) return raw;
    options = source.slice(at + 1, end - 1);
    at = end;
  }
  const body = source.slice(at, range.closeStart);
  if (/\\tcblower\b/.test(body) || /^\s*\\label\b/.test(body)) return raw;
  // Code listings in the box would be split into prose paragraphs, and typing would escape them.
  if (latexCodeEnvironmentPattern.test(body)) return raw;
  const title = /(?:^|,)\s*title\s*=\s*\{([^{}\\]*)\}/.exec(options)?.[1]?.trim() || "";
  const content = parseBlocks(body);
  return {
    type: "container",
    attrs: { environment: "tcolorbox", title, raw: source, format: "latex", bodyStart: at, bodyEnd: range.closeStart },
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
}
