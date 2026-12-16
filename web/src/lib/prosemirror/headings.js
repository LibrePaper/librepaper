import { balancedGroupEnd } from "./inline-scanner.js";

const latexCommands = ["chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph"];
const latexHeadingPattern = /^([ \t\r\n]*)\\(chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*)?(?=[ \t\r\n\[{])/;

export function latexBookLike(source) {
  const declaredClass = /\\documentclass(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(source)?.[1]?.trim().toLowerCase();
  if (declaredClass) return /(?:^|[-_])(?:book|report|memoir|scrbook|scrreprt|extbook|extreport)(?:$|[-_])/.test(declaredClass);
  return /\\chapter\*?(?=[ \t\r\n\[{])/.test(source);
}

export function latexHeadingLevel(command, bookLike = false) {
  const name = String(command || "").replace(/\*$/, "");
  const levels = bookLike
    ? { chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }
    : { section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };
  return levels[name] ?? 1;
}

export function latexHeadingCommandForLevel(level, bookLike = false) {
  const commands = bookLike
    ? ["chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph"]
    : ["section", "subsection", "subsubsection", "paragraph", "subparagraph"];
  return commands[Math.max(0, Math.min(commands.length - 1, Number(level) - 1))];
}

export function parseLatexHeading(raw, bookLike = false) {
  const commandMatch = latexHeadingPattern.exec(raw);
  if (!commandMatch) return null;
  const commandStart = commandMatch[1].length;
  const command = commandMatch[2] + (commandMatch[3] || "");
  const base = command.replace(/\*$/, "");
  if (base === "chapter" && !bookLike) bookLike = true;
  let titleOpen = commandMatch[0].length;
  while (/[ \t\r\n]/.test(raw[titleOpen] || "")) titleOpen++;
  let shortTitle = "", optionRaw = "";
  if (raw[titleOpen] === "[") {
    const optionEnd = balancedGroupEnd(raw, titleOpen, "[", "]");
    if (optionEnd == null) return null;
    optionRaw = raw.slice(titleOpen, optionEnd);
    shortTitle = raw.slice(titleOpen + 1, optionEnd - 1);
    titleOpen = optionEnd;
  }
  while (/[ \t\r\n]/.test(raw[titleOpen] || "")) titleOpen++;
  if (raw[titleOpen] !== "{") return null;
  const titleEnd = balancedGroupEnd(raw, titleOpen, "{", "}");
  if (titleEnd == null) return null;
  const suffix = raw.slice(titleEnd);
  if (!/^\s*(?:\\label\s*\{[^{}]*\}\s*)*$/.test(suffix)) return null;
  const label = /\\label\s*\{([^{}]*)\}/.exec(suffix)?.[1] || "";
  return {
    command, level: latexHeadingLevel(command, bookLike), bookLike, shortTitle, optionRaw,
    label, commandStart, commandEnd: commandMatch[0].length,
    titleStart: titleOpen + 1, titleEnd: titleEnd - 1,
  };
}

export function latexHeadingBoundary(value) {
  return latexHeadingPattern.test(value);
}

export function serializeLatexHeading(raw, title, command = null, bookLike = false) {
  const parsed = parseLatexHeading(raw, bookLike);
  if (!parsed) return null;
  const name = command || parsed.command;
  return raw.slice(0, parsed.commandStart) + `\\${name}` + raw.slice(parsed.commandEnd, parsed.titleStart) +
    title + raw.slice(parsed.titleEnd);
}

// A label ends the heading title. It may follow a space or be attached to the
// title, but an odd number of preceding backslashes makes it literal text.
function typstLabelMatch(body) {
  const match = /(<[^<>\s]+>)([ \t]*)$/.exec(body);
  if (!match) return null;
  let backslashes = 0;
  for (let i = match.index - 1; i >= 0 && body[i] === "\\"; i--) backslashes++;
  return backslashes % 2 ? null : match;
}

export function parseTypstHeading(raw) {
  const leading = /^(?:[ \t]*\r?\n)*[ \t]*/.exec(raw)?.[0] || "";
  const lineEndInRemainder = raw.slice(leading.length).search(/[\r\n]/);
  const lineEnd = lineEndInRemainder < 0 ? raw.length : leading.length + lineEndInRemainder;
  const headerEnd = lineEnd < 0 ? raw.length : lineEnd;
  const line = raw.slice(leading.length, headerEnd);
  const prefix = /^([ \t]*)(=+)([ \t]+)/.exec(line);
  if (!prefix) return null;
  const contentStart = leading.length + prefix[0].length;
  const body = raw.slice(contentStart, headerEnd);
  const labelMatch = typstLabelMatch(body);
  // A label alone on the line after the heading still belongs to it.
  const nextLine = labelMatch ? null : /^(\r?\n)[ \t]*(<[^<>\s]+>)[ \t]*(?=\r?\n|$)/.exec(raw.slice(headerEnd));
  const titleText = (labelMatch ? body.slice(0, labelMatch.index) : body).replace(/[ \t]+$/, "");
  const titleEnd = contentStart + titleText.length;
  const suffix = body.slice(titleText.length) + raw.slice(headerEnd);
  return {
    level: prefix[2].length, titleStart: contentStart, titleEnd,
    label: labelMatch?.[1] || nextLine?.[2] || "", suffix,
    marker: prefix[2], separator: prefix[3],
  };
}

export function serializeTypstHeading(raw, title, level = null) {
  const parsed = parseTypstHeading(raw);
  if (!parsed) return null;
  const marker = "=".repeat(level == null ? parsed.level : Math.max(1, Number(level)));
  return raw.slice(0, parsed.titleStart - parsed.marker.length - parsed.separator.length) +
    marker + parsed.separator + title + parsed.suffix;
}
