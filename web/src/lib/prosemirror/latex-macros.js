import { balancedGroupEnd } from "./inline-scanner.js";

// User-defined environments. A definition is kept as one exact native chunk.
// Only a definition whose begin and end code prints ordinary prose becomes a
// declared environment, so its uses can be edited as paragraphs.
const proseCommands = new Set([
  "par", "smallskip", "medskip", "bigskip", "noindent", "indent", "centering", "raggedright", "raggedleft",
  "textbf", "textit", "textsc", "textsf", "emph", "itshape", "bfseries", "scshape", "sffamily", "slshape", "upshape", "normalfont",
  "tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "quad", "qquad", "enspace",
  "ignorespaces", "ignorespacesafterend", "unskip", "vspace", "hspace", "hfill",
]);
const proseEnvironments = new Set(["center", "quote", "quotation", "flushleft", "flushright"]);
const reservedEnvironments = new Set([
  "verbatim", "lstlisting", "minted", "comment", "figure", "table", "tabular", "itemize", "enumerate",
  "equation", "align", "gather", "frame", "letter", "document",
]);

/** Spaces and tabs, then at most one newline: a blank line ends the definition. */
function readGap(source, at) {
  const gap = /[ \t]*(?:\r?\n[ \t]*)?/y;
  gap.lastIndex = at;
  return at + gap.exec(source)[0].length;
}

/** Parse `\newenvironment` or `\renewenvironment` beginning at start, after optional spaces and tabs. */
function latexEnvironmentDefinition(source, start = 0) {
  const head = /[ \t]*\\(?:re)?newenvironment\*?/y;
  head.lastIndex = start;
  if (!head.exec(source)) return null;
  let at = readGap(source, head.lastIndex);
  const nameEnd = balancedGroupEnd(source, at, "{", "}");
  if (nameEnd == null) return null;
  const name = source.slice(at + 1, nameEnd - 1);
  at = readGap(source, nameEnd);
  let argCount = null;
  if (source[at] === "[") {
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null) return null;
    argCount = source.slice(at + 1, end - 1);
    at = readGap(source, end);
    if (source[at] === "[") {
      const defaultEnd = balancedGroupEnd(source, at, "[", "]");
      if (defaultEnd == null) return null;
      at = readGap(source, defaultEnd);
    }
  }
  const beginEnd = balancedGroupEnd(source, at, "{", "}");
  if (beginEnd == null) return null;
  const beginCode = source.slice(at + 1, beginEnd - 1);
  at = readGap(source, beginEnd);
  const endEnd = balancedGroupEnd(source, at, "{", "}");
  if (endEnd == null) return null;
  const endCode = source.slice(at + 1, endEnd - 1);
  // Only blanks may follow the definition on its last line.
  const tail = /[ \t]*(?:\r?\n|$)/y;
  tail.lastIndex = endEnd;
  if (!tail.test(source)) return null;
  return { name, argCount, beginCode, endCode, endOffset: endEnd };
}

/** Return the offset just after a complete definition that starts a line at start, or null. */
export function latexEnvironmentDefinitionEnd(source, start) {
  return latexEnvironmentDefinition(source, start)?.endOffset ?? null;
}

function simpleCode(code) {
  if (/[$#&%]/.test(code)) return false;
  for (const match of code.matchAll(/\\([A-Za-z]+)|\\/g)) {
    const command = match[1];
    if (!command) return false;
    if (command === "begin" || command === "end") {
      const environment = /^\{([^{}]*)\}/.exec(code.slice(match.index + match[0].length))?.[1];
      if (!proseEnvironments.has(environment)) return false;
    } else if (!proseCommands.has(command)) return false;
  }
  return true;
}

function simpleDefinition(definition) {
  if (definition.argCount !== null) return false;
  if (!/^[A-Za-z]+\*?$/.test(definition.name)) return false;
  if (reservedEnvironments.has(definition.name.replace(/\*$/, ""))) return false;
  return simpleCode(definition.beginCode) && simpleCode(definition.endCode);
}

/** Map each simple `\newenvironment` name to null, the untitled marker. Renewed environments are not declared. */
export function latexEnvironmentDeclarations(source) {
  const declarations = new Map();
  for (const match of source.matchAll(/^[ \t]*\\newenvironment\*?/gm)) {
    const definition = latexEnvironmentDefinition(source, match.index);
    if (definition && simpleDefinition(definition)) declarations.set(definition.name, null);
  }
  return declarations;
}
