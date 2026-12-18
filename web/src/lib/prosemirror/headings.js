import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

const latexCommands = ["part", "chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph", "addchap", "addsec"];
const latexHeadingPattern = /^([ \t\r\n]*)\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph|addchap|addsec)(\*)?(?=[ \t\r\n\[{])/;

export function latexBookLike(source) {
  const declaredClass = /\\documentclass(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(source)?.[1]?.trim().toLowerCase();
  if (declaredClass) return /(?:^|[-_])(?:book|report|memoir|scrbook|scrreprt|extbook|extreport)(?:$|[-_])/.test(declaredClass);
  return /\\chapter\*?(?=[ \t\r\n\[{])/.test(source);
}

export function latexHeadingLevel(command, bookLike = false) {
  const name = String(command || "").replace(/\*$/, "");
  const levels = bookLike
    ? { part: 1, chapter: 1, addchap: 1, section: 2, addsec: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }
    : { part: 1, addchap: 1, section: 1, addsec: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };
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

const typstHeadingCallArgs = new Set(["numbering", "level", "depth", "outlined", "bookmarked"]);

// Top-level comma-separated segments between the parentheses at `open` and `close`.
function splitTypstArgs(raw, open, close) {
  const segments = [];
  let depth = 0, quote = false, start = open + 1;
  for (let i = open + 1; i < close; i++) {
    const char = raw[i];
    if (char === "\\") { i++; continue; }
    if (quote) { if (char === '"') quote = false; continue; }
    if (char === '"') quote = true;
    else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
    else if (char === "," && depth === 0) { segments.push({ start, end: i }); start = i + 1; }
  }
  segments.push({ start, end: close });
  return segments;
}

// `#heading(numbering: none)[Title] <label>` on one line. Only the named
// arguments in typstHeadingCallArgs are accepted, each at most once.
export function typstHeadingOffsetSetting(raw) {
  const match = /^\s*#set\s+heading\s*\(\s*offset\s*:\s*(-?\d+)\s*\)\s*$/.exec(String(raw ?? "").trim());
  if (!match || Math.abs(Number(match[1])) > 12) return null;
  return Number(match[1]);
}

export function parseTypstHeadingCall(raw, headingOffset = 0) {
  const lead = /^(?:[ \t]*\r?\n)*[ \t]*/.exec(raw)[0];
  if (!raw.startsWith("#heading", lead.length)) return null;
  const nameEnd = lead.length + "#heading".length;
  let cursor = nameEnd, open = null;
  if (raw[cursor] === "(") {
    const end = balancedGroupEnd(raw, cursor, "(", ")");
    if (end == null) return null;
    open = cursor;
    cursor = end;
  }
  if (raw[cursor] !== "[") return null;
  const bracketEnd = balancedGroupEnd(raw, cursor, "[", "]");
  if (bracketEnd == null) return null;
  const titleStart = cursor + 1, titleEnd = bracketEnd - 1;
  if (!raw.slice(titleStart, titleEnd).trim()) return null;
  if (/[\r\n]/.test(raw.slice(lead.length, bracketEnd))) return null;
  const labelMatch = /^[ \t]*(<[^<>\s]+>)?[ \t\r\n]*$/.exec(raw.slice(bracketEnd));
  if (!labelMatch) return null;
  let level = 1, levelRange = null, levelArgumentName = "level", levelMode = "default", levelInsert = { at: nameEnd, mode: "paren" };
  if (open != null) {
    const segments = splitTypstArgs(raw, open, cursor - 1).filter(segment => raw.slice(segment.start, segment.end).trim());
    levelInsert = { at: open + 1, mode: "arg" };
    if (segments.length) {
      const leading = raw.slice(segments[0].start, segments[0].end).match(/^[ \t\r\n]*/)[0].length;
      levelInsert = { at: segments[0].start + leading, mode: "first" };
    }
    const seen = new Set();
    for (const segment of segments) {
      const text = raw.slice(segment.start, segment.end);
      const arg = /^([ \t\r\n]*)([A-Za-z_][\w-]*)([ \t\r\n]*):([ \t\r\n]*)([\s\S]*?)[ \t\r\n]*$/.exec(text);
      if (!arg || !arg[5] || !typstHeadingCallArgs.has(arg[2]) || seen.has(arg[2])) return null;
      seen.add(arg[2]);
      if (arg[2] !== "level" && arg[2] !== "depth") continue;
      if (levelRange) return null;
      if (!/^[1-6]$/.test(arg[5])) return null;
      level = Number(arg[5]);
      levelArgumentName = arg[2];
      levelMode = arg[2];
      const valueStart = segment.start + arg[1].length + arg[2].length + arg[3].length + 1 + arg[4].length;
      levelRange = [valueStart, valueStart + arg[5].length];
      levelInsert = null;
    }
  }
  const levelOffset = levelMode === "level" ? 0 : Number(headingOffset) || 0;
  return {
    level: level + levelOffset, titleStart, titleEnd, label: labelMatch[1] || "", suffix: raw.slice(titleEnd), call: true,
    levelRange, levelArgumentName, levelInsert, levelMode, levelOffset,
  };
}

export function parseTypstHeading(raw, headingOffset = 0) {
  const call = parseTypstHeadingCall(raw, headingOffset);
  if (call) return call;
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
  // Without a title, one space belongs to the marker and the others to what follows.
  const separator = titleText ? prefix[3] : prefix[3][0];
  const titleStart = contentStart - prefix[3].length + separator.length, titleEnd = titleStart + titleText.length;
  return {
    level: prefix[2].length + (Number(headingOffset) || 0), levelOffset: Number(headingOffset) || 0, levelMode: "marker", titleStart, titleEnd,
    label: labelMatch?.[1] || nextLine?.[2] || "", suffix: raw.slice(titleEnd),
    marker: prefix[2], separator,
  };
}

export function serializeTypstHeading(raw, title, level = null, levelOffset = 0) {
  const parsed = parseTypstHeading(raw);
  if (!parsed) return null;
  if (parsed.call) return serializeTypstHeadingCall(raw, parsed, title, level, levelOffset);
  const currentLevel = parsed.level + levelOffset;
  const sourceLevel = level == null || Number(level) === currentLevel
    ? parsed.level
    : Math.max(1, Math.min(6, Number(level) - levelOffset));
  const marker = "=".repeat(sourceLevel);
  return raw.slice(0, parsed.titleStart - parsed.marker.length - parsed.separator.length) +
    marker + parsed.separator + title + parsed.suffix;
}

// Keeps every byte of the call except the title (and the level argument when it changed).
function serializeTypstHeadingCall(raw, parsed, title, level, levelOffset = 0) {
  const relative = parsed.levelMode !== "level";
  const effectiveCurrent = parsed.level + (relative ? levelOffset : 0);
  const next = level == null || Number(level) === effectiveCurrent
    ? effectiveCurrent : Math.max(1, Math.min(6, Number(level)));
  const sourceLevel = Math.max(1, Math.min(6, relative ? next - levelOffset : next));
  const bracketTitle = String(title);
  if (balancedGroupEnd(`[${bracketTitle}]`, 0, "[", "]") !== bracketTitle.length + 2) return null;
  let head = raw.slice(0, parsed.titleStart);
  if (next !== effectiveCurrent && parsed.levelRange) {
    const [start, end] = parsed.levelRange;
    head = raw.slice(0, start) + sourceLevel + raw.slice(end, parsed.titleStart);
  } else if (next !== effectiveCurrent) {
    const { at, mode } = parsed.levelInsert;
    const inserted = mode === "paren" ? `(level: ${next})` : mode === "arg" ? `level: ${next}` : `level: ${next}, `;
    head = raw.slice(0, at) + inserted + raw.slice(at, parsed.titleStart);
  }
  return head + bracketTitle + raw.slice(parsed.titleEnd);
}
