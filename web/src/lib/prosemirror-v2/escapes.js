import { escapeNativeText } from "../prosemirror-shared/native.js";

export function escapeLiteralText(text, format, before) {
  const escaped = escapeNativeText(text, format, before);
  return format === "markdown" || format === "quarto" ? escaped.replaceAll("$", () => "\\$") : escaped;
}

/** Encode literal prose for a planner that may rebuild inline style delimiters. */
export function escapeInlineText(text, format) {
  if (format === "org") return text;
  const escaped = escapeLiteralText(text, format);
  if (format === "markdown" || format === "quarto") return escaped.replace(/[\^~]/g, "\\$&");
  if (format === "typst") return escaped.replace(/[/`]/g, "\\$&");
  return escaped;
}

const latexCommands = new Map([
  ["\\textbackslash{}", "\\"], ["\\textasciitilde{}", "~"], ["\\textasciicircum{}", "^"],
]);
const latexCharacters = new Set("{}%#&_$");
// Includes paragraph-start guards and the slash guards used by the V2 codec.
const typstCharacters = new Set("\\{}#*_$[]@/-+.=`");
const markdownPunctuation = /^[!-/:-@[-`{-~]$/;

/** One native escape at a token boundary; unknown commands remain protected. */
export function escapeAt(source, at, format) {
  if (typeof source !== "string" || !Number.isInteger(at) || at < 0 || at >= source.length || source[at] !== "\\") return null;
  if (format === "latex") {
    for (const [spelling, value] of latexCommands) if (source.startsWith(spelling, at)) return { to: at + spelling.length, value };
    return latexCharacters.has(source[at + 1]) ? { to: at + 2, value: source[at + 1] } : null;
  }
  const value = source[at + 1];
  if (format === "typst") {
    const point = source.codePointAt(at + 1);
    if (point == null || value === "u" && source[at + 2] === "{") return null;
    const literal = String.fromCodePoint(point);
    return typstCharacters.has(literal) || /^[\p{L}\p{N}]$/u.test(literal) ? { to: at + 1 + literal.length, value: literal } : null;
  }
  if (format === "markdown" || format === "quarto") return value != null && markdownPunctuation.test(value) ? { to: at + 2, value } : null;
  return null;
}
