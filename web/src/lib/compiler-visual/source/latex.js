import { latexSectionCommands, latexSectionDepth } from "../../latex-language/sections.js";
import { escapeAt } from "../../prosemirror-shared/escapes.js";
import { styleMark } from "../../prosemirror-shared/styles.js";
import { balancedGroupEnd } from "../../prosemirror-shared/inline-scanner.js";
import { latexEnvironment } from "../../prosemirror-shared/advanced.js";

const space = (source, at) => { while (/\s/.test(source[at] || "")) at++; return at; };
const group = (source, at) => balancedGroupEnd(source, at, source[at], source[at] === "[" ? "]" : "}");
/** End of a literal group, ignoring native comments and escaped delimiters. */
export function commentedGroupEnd(source, from, limit, comments, open, close) {
  let depth = 0;
  for (let at = from; at < limit; at++) {
    if (comments.has(at)) { at = comments.get(at) - 1; continue; }
    if (source[at] === "\\") { at++; continue; }
    if (source[at] === open) depth++;
    else if (source[at] === close && --depth === 0) return at + 1;
  }
  return null;
}
/** First offset beyond whitespace and comments, starting at a token boundary. */
export function skipLatexGap(source, at, limit, comments) {
  while (at < limit) {
    if (comments.has(at)) at = comments.get(at);
    else if (/\s/.test(source[at])) at++;
    else break;
  }
  return at;
}
/** End of a Beamer overlay specification such as <2-> at an offset, or null. */
export function overlayEnd(source, at) {
  const overlay = /<[^<>\r\n]*>/y;
  overlay.lastIndex = at;
  return overlay.test(source) ? overlay.lastIndex : null;
}
/** Bounded declaration ownership; definitions are never executed. */
export function latexDeclaration(source, at) {
  const match = /^\\(newenvironment|renewenvironment|(?:New|Renew|Provide)DocumentEnvironment|newcommand|renewcommand|providecommand|(?:New|Renew|Provide)DocumentCommand)\*?(?![A-Za-z@])(?:<>)?/.exec(source.slice(at));
  if (!match) return null;
  let cursor = space(source, at + match[0].length), name;
  if (source[cursor] === "{") {
    const end = group(source, cursor); if (end == null) return null;
    name = source.slice(cursor + 1, end - 1); cursor = end;
  } else {
    const command = /^\\[A-Za-z@]+/.exec(source.slice(cursor));
    if (!command) return null;
    name = command[0]; cursor += name.length;
  }
  let arity = 0, optional = false;
  if (/Document/.test(match[1])) {
    cursor = space(source, cursor);
    if (source[cursor] !== "{") return null;
    const end = group(source, cursor); if (end == null) return null;
    const spec = source.slice(cursor + 1, end - 1).trim().split(/\s+/);
    arity = spec.every((token, index) => token === "m" || !index && token === "s") ? spec.filter(token => token === "m").length : 0;
    cursor = end;
  } else {
    for (let index = 0; index < 2; index++) {
      cursor = space(source, cursor);
      if (source[cursor] !== "[") break;
      const end = group(source, cursor); if (end == null) return null;
      if (!index) arity = /^\d$/.test(source.slice(cursor + 1, end - 1)) ? Number(source[cursor + 1]) : 0;
      else optional = true;
      cursor = end;
    }
  }
  for (let index = 0; index < (/environment|Environment/.test(match[1]) ? 2 : 1); index++) {
    cursor = space(source, cursor);
    if (source[cursor] !== "{") return null;
    const end = group(source, cursor); if (end == null) return null; cursor = end;
  }
  return { to: cursor, name, arity: optional ? 0 : arity };
}
export function latexOpaqueEnd(source, at, limit, macros) {
  const rest = source.slice(at, limit);
  if (rest.startsWith("---")) return at + 3;
  if (rest.startsWith("--") || rest.startsWith("``") || rest.startsWith("''")) return at + 2;
  if (source[at] === "`") return at + 1;
  if (/^\\begin\{/.test(rest)) return latexEnvironment(source, at)?.end ?? null;
  if (/^\\begingroup\b/.test(rest)) {
    const end = source.indexOf("\\endgroup", at + 11);
    if (end >= 0 && end + 9 <= limit && /\\catcode\b/.test(source.slice(at, end))) return end + 9;
  }
  if (/^\\csname\b/.test(rest)) { const end = source.indexOf("\\endcsname", at + 7); return end >= 0 && end + 10 <= limit ? end + 10 : null; }
  if (/^\\tikz\b/.test(rest)) { const end = source.indexOf(";", at); return end >= 0 && end < limit ? end + 1 : null; }
  const verb = /^\\(?:verb|Verb|lstinline)\*?(?![A-Za-z@])/.exec(rest);
  if (verb) {
    let cursor = at + verb[0].length;
    if (source[cursor] === "[") { const end = group(source, cursor); if (end == null) return null; cursor = end; }
    const delimiter = source[cursor];
    if (!delimiter || /[\s{]/.test(delimiter)) return null;
    const end = source.indexOf(delimiter, cursor + 1);
    return end >= 0 && end < limit ? end + 1 : null;
  }
  const command = /^\\([A-Za-z@]+)\*?/.exec(rest);
  if (!command) return null;
  let cursor = at + command[0].length;
  if (source[cursor] === "<") { const end = source.indexOf(">", cursor + 1); if (end < 0 || end >= limit) return null; cursor = end + 1; }
  let count = 0;
  while (source[cursor] === "{" || source[cursor] === "[") {
    const end = group(source, cursor); if (end == null || end > limit) return null;
    if (source[cursor] === "{") count++; cursor = end;
  }
  const arity = macros.get("\\" + command[1]) || 0;
  while (count < arity) {
    cursor = space(source, cursor);
    if (cursor >= limit) return null;
    if (source[cursor] === "{") { const end = group(source, cursor); if (end == null || end > limit) return null; cursor = end; }
    else if (source[cursor] === "\\") { const token = /^\\(?:[A-Za-z@]+|.)/.exec(source.slice(cursor, limit)); if (!token) return null; cursor += token[0].length; }
    else cursor += String.fromCodePoint(source.codePointAt(cursor)).length;
    count++;
  }
  return cursor;
}

// The parse-local macro map also keys this once-per-snapshot primitive override scan.
const primitiveOverrides = new WeakMap();
export function shadowed(source, name, macros) {
  if (!primitiveOverrides.has(macros)) primitiveOverrides.set(macros, new Set([...source.matchAll(/\\(?:def|gdef|edef|xdef|let)\s*(\\[A-Za-z@]+)/g)].map(match => match[1])));
  return macros.has(name) || primitiveOverrides.get(macros).has(name);
}
export const inlineObjects = new Set(["LaTeX", "LaTeXe", "TeX", "LuaLaTeX", "XeLaTeX", "XeTeX", "BibTeX", "pdfTeX",
  "cite", "citet", "citep", "citeauthor", "citeyear", "autocite", "parencite", "textcite",
  "citealt", "citealp", "citenum", "citetext", "citeyearpar", "citefullauthor", "citetitle", "citedate", "citeurl", "citefield",
  "smartcite", "supercite", "footcite", "footfullcite", "fullcite", "volcite", "pvolcite", "notecite", "pnotecite",
  "cites", "parencites", "textcites", "smartcites", "autocites", "footcites", "supercites",
  "Cite", "Citet", "Citep", "Citealt", "Citealp", "Citeauthor", "Parencite", "Textcite", "Smartcite", "Autocite",
  "Cites", "Parencites", "Textcites", "Autocites", "Smartcites",
  "textquotedblleft", "textquotedblright", "textquoteleft", "textquoteright",
  "ref", "pageref", "eqref", "autoref", "cref", "Cref", "zcref", "Zcref", "cpageref", "Cpageref", "vref", "Vref"]);
const textCommands = new Set(["textbf", "emph", "textit", "textsc", "textrm", "textsf", "texttt", "textnormal", "textup", "textmd", "textsl", "underline", "enquote", "textsuperscript", "textsubscript", "alert", "beamerbutton", "todo", "TODO", "fixme", "FIXME", "placeholder"]);
const linkCommands = new Set(["href", "hyperlink"]);
// polyglossia's \text<language> commands print literal text; the preamble is never read.
const polyglossiaLanguages = ["french", "german", "english", "spanish", "italian", "portuguese", "dutch", "russian", "greek", "latin", "polish", "czech", "swedish", "danish", "norwegian", "finnish", "turkish", "arabic", "hebrew"];
/** Literal body scanner; callers retain their additional forbidden native characters. */
export function latexLiteralBody(source, from, to, extra) {
  for (let at = from; at < to; at++) {
    const escaped = escapeAt(source, at, "latex");
    if (escaped && escaped.to <= to) at = escaped.to - 1;
    else if ("\\{}$%#&^~".includes(source[at]) || extra.includes(source[at])) return false;
  }
  return true;
}
// Number of protected mandatory arguments before the literal text argument.
const textShapes = new Map(/** @type {[string, number][]} */ ([
  ...["MakeUppercase", "MakeLowercase", "uppercase", "lowercase", "uline", "uuline", "uwave", "sout", "xout", "dashuline", "dotuline", "ul", "st", "hl", "so", "textquote", "citetext", ...polyglossiaLanguages.map(language => `text${language}`)].map(name => [name, 0]),
  ...["textcolor", "colorbox", "foreignlanguage", "foreignquote"].map(name => [name, 1]), ["fcolorbox", 2],
]));
/** Known textual arguments, not macro expansion: options and link targets stay native. */
export function latexTextArgument(source, at, limit, macros, closeGroup = null) {
  const command = /^\\([A-Za-z@]+)(\*?)/.exec(source.slice(at, limit));
  if (!command || shadowed(source, "\\" + command[1], macros)) return null;
  const name = command[1];
  let cursor = at + command[0].length;
  if (name === "noindent") return { to: cursor, bodyFrom: null, bodyTo: null, mark: null };
  if (!textCommands.has(name) && !linkCommands.has(name) && !textShapes.has(name)) return null;
  cursor = space(source, cursor);
  const overlay = overlayEnd(source, cursor);
  if (overlay != null) cursor = space(source, overlay);
  if (source[cursor] === "[") {
    const end = closeGroup ? closeGroup(cursor) : group(source, cursor); if (end == null || end > limit) return null;
    cursor = space(source, end);
  }
  for (let index = 0; index < (linkCommands.has(name) ? 1 : textShapes.get(name) || 0); index++) {
    if (source[cursor] !== "{") return null;
    const end = closeGroup ? closeGroup(cursor) : group(source, cursor); if (end == null || end > limit) return null;
    cursor = space(source, end);
  }
  if (source[cursor] !== "{") return null;
  const end = closeGroup ? closeGroup(cursor) : group(source, cursor);
  if (end == null || end > limit) return null;
  if (textShapes.has(name) && !latexLiteralBody(source, cursor + 1, end - 1, "\r\n")) return null;
  return { to: end, bodyFrom: cursor + 1, bodyTo: end - 1,
    mark: overlay != null ? null : styleMark("latex", "\\" + name + "{") };
}
export function latexInlineStart(source, at, limit, macros, closeGroup = null) {
  const argument = latexTextArgument(source, at, limit, macros, closeGroup);
  if (argument) return argument.to;
  // Known native inline objects can lead prose without exposing their arguments.
  const command = /^\\([A-Za-z@]+)/.exec(source.slice(at, limit));
  if (command && inlineObjects.has(command[1]) && !shadowed(source, command[0], macros)) {
    const end = latexOpaqueEnd(source, at, limit, macros);
    return end != null && (/(?:TeX|LaTeXe)$/.test(command[1]) || /^\*?(?:\[[^\]\r\n]*\])*\{/.test(source.slice(at + command[0].length, end))) ? end : null;
  }
  return /^\\(?:verb|Verb|lstinline)\*?(?![A-Za-z@])/.test(source.slice(at, limit)) ? latexOpaqueEnd(source, at, limit, macros) : null;
}

const frontHeadings = new Set([...latexSectionCommands, "addsec", "addchap"]);

// Only literal argument positions are projected. Optional labels, short titles,
// variable names and class-specific control arguments remain native.
const frontArguments = new Map(/** @type {[string, string][]} */ ([
  ...["title", "subtitle", "author", "affiliation", "affil", "institute", "keywords", "subject", "dedicatory", "thanks", "authornote", "cortext", "titlerunning", "authorrunning", "date", "opening", "closing", "encl", "cc", "frametitle", "framesubtitle", "note", "cvlistitem"].map(name => [name, "t"]),
  ["address", "t"], ["name", "tt"], ["cvitem", "tt"], ["cvitemwithcomment", "ttt"], ["cventry", "tttttt"],
  ["setkomavar", "mt"],
  ...[...frontHeadings].map(name => [name, "t"]),
]));
const frontRoles = new Map([
  ["title", "title"], ["subtitle", "subtitle"], ["author", "author"], ["date", "date"],
  ["affiliation", "affiliation"], ["affil", "affiliation"], ["institute", "affiliation"],
]);
// Ordinary ProseMirror headings start at level 1 for \section and stop at \subsubsection.
const editableHeadings = latexSectionCommands.slice(latexSectionDepth("section") - 1, latexSectionDepth("subsubsection"));
const editableHeadingStart = new RegExp(`^\\\\(${editableHeadings.join("|")})(\\*?)\\{`);
export const maxLatexHeadingLevel = editableHeadings.length;
export const latexHeadingPrefix = (level, star = "") => `\\${editableHeadings[level - 1]}${star}{`;
export function latexHeadingStart(text) {
  const match = editableHeadingStart.exec(text);
  return match && { length: match[0].length, level: editableHeadings.indexOf(match[1]) + 1, star: match[2] };
}

/** A known text-bearing call, bounded by the parser's comment-aware group scanner. */
export function latexFrontBlock(source, at, limit, macros, closeGroup) {
  const command = /^\\([A-Za-z@]+)\*?/.exec(source.slice(at, limit));
  const shape = command && !macros.has("\\" + command[1]) && frontArguments.get(command[1]);
  if (!shape) return null;
  // Preserve the established ordinary heading block path.
  if (editableHeadings.includes(command[1]) && source[at + command[0].length] === "{") return null;
  let cursor = at + command[0].length;
  const parts = [];
  const next = () => {
    cursor = space(source, cursor);
    if (source[cursor] !== "[" && source[cursor] !== "{") return null;
    const from = cursor, end = closeGroup(cursor);
    if (end == null || end > limit) return null;
    cursor = end;
    return { from: from + 1, to: end - 1 };
  };
  cursor = space(source, cursor);
  if (source[cursor] === "<") cursor = space(source, overlayEnd(source, cursor) ?? cursor);
  if (source[cursor] === "[" && !next()) return null;
  for (const kind of shape) {
    cursor = space(source, cursor);
    if (source[cursor] !== "{") return null;
    const part = next();
    if (!part) return null;
    if (kind === "t") parts.push(part);
  }
  if (command[1] === "address") for (let index = 0; index < 2; index++) {
    const nextAt = space(source, cursor);
    if (source[nextAt] !== "{") break;
    const part = next(); if (!part) return null; parts.push(part);
  }
  const role = frontRoles.get(command[1]) ?? null;
  return { to: cursor, heading: frontHeadings.has(command[1]), role, parts };
}
