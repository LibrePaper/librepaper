import { escapeParagraphStart } from "../prosemirror-shared/native.js";
import { escapeInlineText } from "../prosemirror-v2/escapes.js";

// The edit owns only [from,to). Refuse a new block marker if disarming it
// would require rewriting a neighbouring character outside that interval.
export function encode(project, file, from, to, text, run) {
  if (/[\r\n\t\0]/.test(text) || !text.isWellFormed()) return null;
  if (run?.inlineCode) {
    const ext = file.split(".").pop().toLowerCase();
    if (!/^(md|markdown|qmd|typ)$/.test(ext) || !/^[\p{L}\p{N}]*$/u.test(text)) return null;
    const source = project.texts[file];
    const lo = run.from, hi = run.to;
    if (typeof source !== "string" || source[lo - 1] !== "`" || source[hi] !== "`" ||
        source[lo - 2] === "`" || source[hi + 1] === "`") return null;
    const next = source.slice(lo, from) + text + source.slice(to, hi);
    return next && next === next.trim() ? text : null;
  }
  const format = formatFor(project, file);
  const encoded = literalText(text, format);
  if (encoded == null || format === "latex" || format === "html") return encoded;
  const source = project.texts[file];
  const left = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
  const right = /^[^\r\n]*/.exec(source.slice(to))[0];
  const line = left + encoded + right;
  const escaped = escapeParagraphStart(line, format);
  if (line === escaped || escapeParagraphStart(left + source.slice(from, to) + right, format) !==
      left + source.slice(from, to) + right) return encoded;
  if (!escaped.startsWith(left) || !escaped.endsWith(right) || !encoded) return null;
  return escaped.slice(left.length, escaped.length - right.length);
}

export function formatFor(project, file) {
  const ext = file.split(".").pop().toLowerCase();
  return ({ md: "markdown", markdown: "markdown", qmd: "quarto", tex: "latex", typ: "typst",
    htm: "html", html: "html" })[ext] ?? project.format;
}

function literalText(text, format) {
  if (format === "html") return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  if (!["markdown", "quarto", "typst", "latex"].includes(format)) return null;
  const encoded = escapeInlineText(text, format);
  if (format === "latex") return encoded;
  return format === "typst" ? encoded.replace(/[<>~]/g, "\\$&") : encoded.replace(/[&@]/g, "\\$&");
}

// Verify the output against the same forward encoder. Paragraph guards
// can add one backslash to an otherwise literal punctuation character.
export function literalGaps(project, file, text, insert) {
  const format = formatFor(project, file);
  const guarded = format === "typst" || format === "markdown" || format === "quarto";
  const gaps = [];
  let source = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === insert[source] && !/[\\&]/.test(text[at])) {
      source++;
      continue;
    }
    const char = text[at];
    let encoded = literalText(char, format);
    if (guarded && encoded === char && insert[source] === "\\" && /[-+*=.:~/)]/.test(char)) encoded = "\\" + char;
    if (encoded == null || !insert.startsWith(encoded, source)) return null;
    if (encoded !== char) gaps.push({ at, source, length: encoded.length });
    source += encoded.length;
  }
  return source === insert.length ? gaps : null;
}
