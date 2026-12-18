import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

// Raw LaTeX that Markdown shows as source only. Nothing here is executed or expanded.

// Pandoc reads every `\command` as raw TeX. Only these logos become objects: their empty
// braces hold no prose, and a writer who empties `\emph{...}` can still type in it again.
const logos = /\\(?:LaTeXe?|TeX)\{\}/g;
const logoAt = /\\(?:LaTeXe?|TeX)\{\}/y;
const PLACE = "\uE010";
const matchAt = (pattern, source, at) => {
  pattern.lastIndex = at;
  return pattern.exec(source);
};

/** The logo at `at`. Inside emphasis or another style it stays text, because an atom would split the style. */
export function latexLogoAt(source, at, parseStyles) {
  const found = matchAt(logoAt, source, at)?.[0];
  if (!found) return null;
  const items = parseStyles(source.slice(0, at) + PLACE + source.slice(at + found.length));
  return items.some(item => (item.type !== "text" || item.marks?.length) &&
    String(item.text ?? item.attrs?.value).includes(PLACE)) ? null : found;
}

const declarationHead = /\\(?:(?:re)?newcommand|providecommand)\*?\s*(?:\{\s*\\[A-Za-z@]+\s*\}|\\[A-Za-z@]+)\s*(\[\d\])?\s*|\\def\s*\\[A-Za-z@]+\s*(?:#\d)*\s*/y;
const declarationEnd = /[ \t]*(?:\r?\n\s*|$)/y;

/** Whether a paragraph holds complete macro declarations and nothing else, each starting on its own line. */
export function isLatexDeclaration(body) {
  let at = 0;
  do {
    const head = matchAt(declarationHead, body, at);
    if (!head) return false;
    at += head[0].length;
    if (head[1] && body[at] === "[") {
      at = balancedGroupEnd(body, at, "[", "]") ?? body.length;
      while (/\s/.test(body[at] || "")) at++;
    }
    const close = balancedGroupEnd(body, at, "{", "}");
    const end = close == null ? null : matchAt(declarationEnd, body, close);
    if (!end) return false;
    at = close + end[0].length;
  } while (at < body.length);
  return true;
}

/** The source of a logo atom in Markdown, or null for any other node. */
export const logoSource = node => node.type.name === "raw_inline" && ["markdown", "quarto"].includes(node.attrs.format) &&
  matchAt(logoAt, node.attrs.value, 0)?.[0] === node.attrs.value ? node.attrs.value : null;

// Any paragraph that starts with the command. Whether it is complete shows in the source only: there `{\\}` is closed, as text it is `{\}`.
const declarationStart = /^\s*\\(?:(?:re)?newcommand|providecommand|def)(?![A-Za-z@])/;
const startsDeclaration = node => node.type.name === "paragraph" && declarationStart.test(node.firstChild?.text ?? "");

/**
 * Whether an edited range holds one of these objects, or text that may now read back as one,
 * such as `\LaTeXx{}` without its `x`. The caller then shows the parsed source again.
 * In one paragraph it reads as far around the edit as the longest logo. Another syntax needs a test and a limit of its own.
 */
export function touchesRawLatex(doc, from, to) {
  const $from = doc.resolve(from), $to = doc.resolve(to), { parent } = $from;
  if (!parent.isTextblock || parent !== $to.parent) {
    // A split or a block-level edit, such as a heading made a paragraph, can leave a declaration in any paragraph here.
    let found = false;
    doc.nodesBetween(from, to, node => !(found ||= startsDeclaration(node)));
    return found;
  }
  if (startsDeclaration(parent)) return true;
  for (let index = $from.index(); index < $to.indexAfter(); index++) if (logoSource(parent.child(index)) != null) return true;
  const reach = "\\LaTeXe{}".length, start = Math.max(0, $from.parentOffset - reach);
  const near = parent.textBetween(start, Math.min(parent.content.size, $to.parentOffset + reach), "", "\ufffc");
  return [...near.matchAll(logos)].some(match =>
    start + match.index < $to.parentOffset && start + match.index + match[0].length > $from.parentOffset);
}
