import { latexCodeEnvironmentPattern, latexEnvironment } from "../prosemirror-shared/advanced.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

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
  if (!/^\\begin\{(?:tcolorbox|mdframed|fullwidth)\}/.test(source.slice(leading))) return null;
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
    attrs: { environment: range.environment, title, raw: source, format: "latex", bodyStart: at, bodyEnd: range.closeStart },
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
}

/** Environments declared with \newtcbtheorem, which take `[options]{title}{id}`. */
export function latexTcbTheoremDeclarations(source) {
  const declaration = /\\(?:(?:re)?newtcbtheorem|(?:New|Renew|Provide|Declare)TcbTheorem)\s*(?:\[[^\]]*\]\s*)?\{([^{}\\]+)\}/g;
  return Array.from(source.matchAll(declaration), match => /** @type {const} */ ([match[1], { tcbTheorem: true }]));
}

/** A title with each brace group among its text as one source object, or null when a style and a group overlap. */
function groupTitleBraces(items) {
  const out = [];
  let depth = 0;
  for (const item of items.flatMap(item => item.text?.split(/([{}])/).filter(Boolean).map(text => ({ ...item, text })) ?? item)) {
    // A group behind a command is its argument.
    if (item.text === "{" && !depth && /\\[A-Za-z@]+\*?(?:\s*(?:\[[^\]]*\]|\{[^{}]*\}))*\s*$/.test(out.map(({ text, attrs }) => text ?? attrs.raw ?? attrs.value).join(""))) return null;
    if (item.text === "{" && !depth++) out.push({ type: "raw_inline", attrs: { value: "", format: "latex" } });
    if (!depth) { out.push(item); continue; }
    if (item.marks?.length) return null;
    out.at(-1).attrs.value += item.text ?? item.attrs.raw ?? item.attrs.value;
    if (item.text === "}") depth--;
  }
  return out;
}

/**
 * Parse a declared tcolorbox theorem like a Beamer frame: its title is a heading
 * and its body is ordinary blocks. The options and the id stay in the wrapper's source.
 */
export function parseLatexTcbTheorem(source, declarations, parseBlocks, parseInline) {
  const leading = source.match(/^\s*/)[0].length;
  const name = /^\\begin\{([^{}]+)\}/.exec(source.slice(leading))?.[1];
  if (!declarations?.get(name)?.tcbTheorem) return null;
  const range = latexEnvironment(source, leading);
  if (!range || source.slice(range.end).trim()) return null;
  // Arguments can be on lines of their own, but not after a blank line.
  const skip = at => at + /^[ \t]*(?:\r?\n[ \t]*)?/.exec(source.slice(at))[0].length;
  let at = skip(range.openEnd);
  if (source[at] === "[") {
    const end = tcolorboxOptionsEnd(source, at);
    if (end == null) return null;
    at = skip(end);
  }
  // Without a title argument this is not the declared form, so it reads as any other theorem.
  if (source[at] !== "{") return null;
  const raw = { type: "raw_block", attrs: { value: source, format: "latex" } };
  const titleEnd = balancedGroupEnd(source, at, "{", "}");
  const bodyStart = titleEnd == null ? null : balancedGroupEnd(source, skip(titleEnd), "{", "}");
  if (bodyStart == null || bodyStart > range.closeStart) return raw;
  const titleFrom = at + 1, titleTo = titleEnd - 1;
  const title = source.slice(titleFrom, titleTo), body = source.slice(bodyStart, range.closeStart);
  if (/\r?\n[ \t]*\r?\n/.test(title) || /\\tcblower\b/.test(body) || latexCodeEnvironmentPattern.test(body)) return raw;
  // Deleting one brace of a group shown as text would move the end of the title.
  const content = groupTitleBraces(title ? parseInline(title) : []);
  if (!content) return raw;
  return {
    type: "container",
    attrs: { environment: name, frameTitle: true, titleMode: "tcb-theorem", titleFrom, titleTo,
      bodyStart, bodyEnd: range.closeStart, raw: source, format: "latex" },
    content: [{ type: "heading", attrs: { level: 4, command: "frame-title", format: "latex" }, content }, ...parseBlocks(body)],
  };
}
