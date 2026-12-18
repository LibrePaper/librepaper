import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { isShortcodeLabel } from "./quarto-shortcodes.js";

const plainLabel = (text, format) => {
  if (!text || /[\r\n]/.test(text)) return false;
  const forbidden = format === "markdown" || format === "quarto"
    ? /[\\`*_~$\[\]]/
    : format === "latex" ? /[\\{}$%]/ : /[\\#*_$\[\]]/;
  return !forbidden.test(text);
};

function markdownWikiAt(source, start, format) {
  if (!source.startsWith("[[", start) || source[start - 1] === "!" || source[start - 1] === "[") return null;
  const match = /^\[\[((?:\\.|[^\\\[\]\r\n|])+)\|((?:\\.|[^\\\[\]\r\n|])+)\]\]/.exec(source.slice(start));
  if (!match) return null;
  const explicit = value => /^https?:\/\/[^\s<>]+$/.test(value);
  const leftURL = explicit(match[1]), rightURL = explicit(match[2]);
  if (leftURL === rightURL) return null;
  const label = leftURL ? match[2] : match[1];
  // The editor escapes punctuation typed into prose. Keep those escapes in
  // source while accepting them on the next parse as part of this same label.
  const decoded = label.replace(/\\([\\\[\]|])/g, "$1");
  if (!plainLabel(label.replace(/\\[\\\[\]|]/g, "x"), format)) return null;
  return { from: start, to: start + match[0].length, text: decoded,
    destination: leftURL ? match[1] : match[2], title: "",
    sourceOpen: leftURL ? "[[" + match[1] + "|" : "[[",
    sourceClose: leftURL ? "]]" : "|" + match[2] + "]]", editable: true };
}

function markdownLinkAt(source, start, format) {
  if (source[start] !== "[" || source[start - 1] === "!") return null;
  let depth = 0, labelEnd = -1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "\\") { i++; continue; }
    if (source[i] === "[") depth++;
    else if (source[i] === "]" && --depth === 0) { labelEnd = i; break; }
  }
  if (labelEnd < 0 || source[labelEnd + 1] !== "(") return null;
  let parens = 0, quote = null, close = -1;
  for (let i = labelEnd + 1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") { i++; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === "(") parens++;
    else if (char === ")" && --parens === 0) { close = i; break; }
  }
  if (close < 0) return null;
  const label = source.slice(start + 1, labelEnd);
  const body = source.slice(labelEnd + 2, close).trim();
  if (!body) return null;
  let destination = body, title = "";
  // A quoted/parenthesized title is separated from the destination by space.
  // Keep the entire original suffix on the mark; these parsed values are for
  // the view and are never used to regenerate a changed destination.
  const titleAt = body.search(/[ \t]+(?:"|'|\()/);
  if (titleAt >= 0) {
    destination = body.slice(0, titleAt).trimEnd();
    title = body.slice(titleAt).trim();
  }
  let end = close + 1;
  if (source[end] === "{") {
    const attrsEnd = source.indexOf("}", end + 1);
    if (attrsEnd >= 0) end = attrsEnd + 1;
  }
  return {
    from: start, to: end, text: label, destination, title,
    sourceOpen: "[", sourceClose: source.slice(labelEnd, end),
    editable: plainLabel(label, format) && !isShortcodeLabel(label),
  };
}

export function normalizeReferenceLabel(label) {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

export function parseReferenceDefinition(source) {
  const match = /^\[([^\]\r\n]+)\]:[ \t]*(?:<([^>\r\n]+)>|([^\s\r\n]+))(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/.exec(source);
  if (!match || match[1].startsWith("^")) return null;
  return {
    label: match[1],
    destination: match[2] ?? match[3],
    title: match[4] ?? match[5] ?? match[6] ?? "",
  };
}

export function parseReferenceLinkAt(source, start, definitions) {
  if (source[start] !== "[" || source[start - 1] === "!") return null;
  let depth = 0, labelEnd = -1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "\\") { i++; continue; }
    if (source[i] === "[") depth++;
    else if (source[i] === "]" && --depth === 0) { labelEnd = i; break; }
  }
  if (labelEnd < 0) return null;
  const label = source.slice(start + 1, labelEnd);
  if (!label || label.startsWith("^")) return null;
  let end = labelEnd + 1;
  let referenceLabel = label;
  let explicit = false;
  if (source[end] === "[") {
    let secondEnd = -1;
    for (let i = end + 1; i < source.length; i++) {
      if (source[i] === "\\") { i++; continue; }
      if (source[i] === "]") { secondEnd = i; break; }
      if (source[i] === "[") return null;
    }
    if (secondEnd < 0) return null;
    const supplied = source.slice(end + 1, secondEnd);
    if (!supplied) return null;
    referenceLabel = supplied;
    end = secondEnd + 1;
    explicit = true;
  }
  // Shortcut and collapsed references are left literal because their key is
  // the text being edited; changing it would silently break the target.
  if (!explicit || source[end] === "(" || source[end] === "{") return null;
  const definition = definitions?.get(normalizeReferenceLabel(referenceLabel));
  if (!definition) return null;
  return {
    from: start, to: end, text: label, destination: definition.destination,
    title: definition.title, sourceOpen: "[", sourceClose: source.slice(labelEnd, end),
    editable: plainLabel(label, "markdown") && !isShortcodeLabel(label), explicit,
  };
}

function latexHrefAt(source, start) {
  const command = /^\\(href|hyperref|hypertarget|hyperlink)(?![A-Za-z@])[ \t]*/.exec(source.slice(start));
  if (!command) return null;
  const targetStart = start + command[0].length;
  const [open, close] = command[1] === "hyperref" ? "[]" : "{}";
  if (source[targetStart] !== open) return null;
  const targetEnd = balancedGroupEnd(source, targetStart, open, close);
  if (targetEnd == null) return null;
  let textStart = targetEnd;
  while (/[ \t]/.test(source[textStart] || "")) textStart++;
  if (source[textStart] !== "{") return null;
  const textEnd = balancedGroupEnd(source, textStart, "{", "}");
  if (textEnd == null) return null;
  const label = source.slice(textStart + 1, textEnd - 1);
  return {
    from: start, to: textEnd, text: label,
    destination: source.slice(targetStart + 1, targetEnd - 1), title: "",
    sourceOpen: source.slice(start, textStart + 1), sourceClose: "}",
    editable: plainLabel(label, "latex"),
    ...(command[1] === "hypertarget" ? { emptyPolicy: "keep" } : {}),
  };
}

function typstLinkAt(source, start) {
  if (!source.startsWith("#link", start) || /[\w-]/.test(source[start + 5] || "")) return null;
  let callStart = start + 5;
  while (/[ \t]/.test(source[callStart] || "")) callStart++;
  if (source[callStart] !== "(") return null;
  const callEnd = balancedGroupEnd(source, callStart, "(", ")");
  if (callEnd == null) return null;
  let textStart = callEnd;
  while (/[ \t]/.test(source[textStart] || "")) textStart++;
  if (source[textStart] !== "[") return null;
  const textEnd = balancedGroupEnd(source, textStart, "[", "]");
  if (textEnd == null) return null;
  const label = source.slice(textStart + 1, textEnd - 1);
  const target = source.slice(callStart + 1, callEnd - 1).trim();
  return {
    from: start, to: textEnd, text: label, destination: target, title: "",
    sourceOpen: source.slice(start, textStart + 1), sourceClose: "]",
    editable: plainLabel(label, "typst"),
  };
}

export function parseLinkAt(source, start, format) {
  if (format === "markdown" || format === "quarto") return markdownWikiAt(source, start, format) || markdownLinkAt(source, start, format);
  if (format === "latex") return latexHrefAt(source, start);
  if (format === "typst") return typstLinkAt(source, start);
  return null;
}

export function findLinkCandidates(source, format) {
  const prefix = format === "latex" ? /\\(?:href|hyperref|hypertarget|hyperlink)/g : format === "typst" ? /#link\b/g : /(?<!!)\[/g;
  const found = [];
  for (const match of source.matchAll(prefix)) {
    const link = parseLinkAt(source, match.index, format);
    if (link) found.push({ ...link, value: source.slice(link.from, link.to), type: "link" });
  }
  return found;
}

/** Bounded literal prose grammar for styled href labels, without macro expansion. */
export function literalLatexLinkLabel(source, active = []) {
  if (!source || /[\r\n]/.test(source)) return false;
  for (let at = 0; at < source.length;) {
    const char = source[at];
    if (char === "\\") {
      if (/[%$&_#{}]/.test(source[at + 1] || "")) { at += 2; continue; }
      const style = /^\\(emph|textit|textbf)\{/.exec(source.slice(at));
      if (!style) return false;
      const family = style[1] === "textbf" ? "strong" : "em";
      if (active.includes(family)) return false;
      const open = at + style[0].length - 1;
      const end = balancedGroupEnd(source, open, "{", "}");
      if (end == null || !literalLatexLinkLabel(source.slice(open + 1, end - 1), [...active, family])) return false;
      at = end;
      continue;
    }
    if (/[{}$%&#_^~]/.test(char)) return false;
    at++;
  }
  return true;
}
