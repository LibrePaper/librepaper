import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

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

/** Parse a native environment declaration beginning at start, after optional spaces and tabs. */
function latexEnvironmentDefinition(source, start = 0) {
  const head = /[ \t]*\\(?:(?:re)?newenvironment\*?|NewDocumentEnvironment)/y;
  head.lastIndex = start;
  const command = head.exec(source);
  if (!command) return null;
  let at = readGap(source, head.lastIndex);
  const nameEnd = balancedGroupEnd(source, at, "{", "}");
  if (nameEnd == null) return null;
  const name = source.slice(at + 1, nameEnd - 1);
  at = readGap(source, nameEnd);
  let hasArguments = false, argumentCount = 0, defaultArgument = null;
  if (command[0].endsWith("NewDocumentEnvironment")) {
    const signatureEnd = balancedGroupEnd(source, at, "{", "}");
    if (signatureEnd == null) return null;
    hasArguments = signatureEnd !== at + 2;
    at = readGap(source, signatureEnd);
  } else if (source[at] === "[") {
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null) return null;
    const count = source.slice(at + 1, end - 1).trim();
    argumentCount = /^\d+$/.test(count) ? Number(count) : 0;
    hasArguments = count !== "0";
    at = readGap(source, end);
    if (source[at] === "[") {
      const defaultEnd = balancedGroupEnd(source, at, "[", "]");
      if (defaultEnd == null) return null;
      hasArguments = true;
      defaultArgument = source.slice(at + 1, defaultEnd - 1);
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
  return { name, hasArguments, argumentCount, defaultArgument, beginCode, endCode, endOffset: endEnd };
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
  if (definition.hasArguments) return false;
  if (!/^[A-Za-z]+\*?$/.test(definition.name)) return false;
  if (reservedEnvironments.has(definition.name.replace(/\*$/, ""))) return false;
  return simpleCode(definition.beginCode) && simpleCode(definition.endCode);
}

/** Map each simple `\newenvironment` name to null, the untitled marker. Renewed environments are not declared. */
export function latexEnvironmentDeclarations(source) {
  const declarations = new Map();
  for (const match of source.matchAll(/^[ \t]*\\(?:newenvironment\*?|NewDocumentEnvironment)/gm)) {
    const definition = latexEnvironmentDefinition(source, match.index);
    if (!definition) continue;
    if (simpleDefinition(definition)) {
      declarations.set(definition.name, null);
      continue;
    }
    // A single bounded optional-title wrapper can be projected as prose. Its
    // definition remains raw source; the editor never evaluates its body.
    const placeholders = definition.beginCode.match(/#\d/g) || [];
    const safeDefault = definition.defaultArgument != null && !/[\\{}$#%&_]/.test(definition.defaultArgument);
    const expandedBegin = safeDefault ? definition.beginCode.replace(/#1/g, definition.defaultArgument) : "";
    if (/^[A-Za-z]+\*?$/.test(definition.name) && !reservedEnvironments.has(definition.name.replace(/\*$/, "")) && definition.argumentCount === 1 && definition.defaultArgument != null && placeholders.length === 1 &&
        placeholders[0] === "#1" && safeDefault && simpleCode(expandedBegin) && simpleCode(definition.endCode)) {
      declarations.set(definition.name, { defaultTitle: definition.defaultArgument, optionalTitle: true });
    }
  }
  return declarations;
}

/** Recognize one-token font aliases without evaluating their replacement text. */
export function latexCommandDeclarations(source) {
  const names = new Set();
  const declaration = /^[ \t]*\\newcommand\*?[ \t]*(?:\{\\([A-Za-z@]+)\}|\\([A-Za-z@]+))[ \t]*\[1\][ \t]*\{\\(?:emph|textit|textbf|texttt)[ \t]*\{#1\}\}[ \t]*\r?$/gm;
  for (const match of source.matchAll(declaration)) names.add(match[1] || match[2]);
  return names;
}

/** Source spans for one-token, unbraced uses of only the supported declarations. */
export function latexCommandArgumentAtoms(source, declarations) {
  if (!declarations?.size) return [];
  const atoms = [];
  const escaped = at => {
    let slashes = 0;
    for (let index = at - 1; index >= 0 && source[index] === "\\"; index--) slashes++;
    return slashes % 2 === 1;
  };
  const comments = [...source.matchAll(/(^|[^\\])(?:\\\\)*%[^\n]*/g)].map(match => [match.index + match[0].indexOf("%"), match.index + match[0].length]);
  for (const match of source.matchAll(/\\([A-Za-z@]+)/g)) {
    const name = match[1], from = match.index;
    if (!declarations.has(name) || escaped(from) || comments.some(([start, end]) => start <= from && from < end)) continue;
    let at = from + match[0].length;
    if (source[at] === "*") continue;
    const gap = /^[ \t]*/.exec(source.slice(at))[0];
    at += gap.length;
    if (!/[A-Za-z0-9]/.test(source[at] || "")) continue;
    atoms.push({ from, to: at + 1, value: source.slice(from, at + 1) });
  }
  return atoms;
}

/** Literal xparse d() m signatures only; replacement code is never evaluated. */
export function latexDelimitedDeclarations(source) {
  const names = new Set();
  const declaration = /^[ \t]*\\NewDocumentCommand[ \t]*\{\\([A-Za-z@]+)\}[ \t]*\{[ \t]*d\(\)[ \t]+m[ \t]*\}[ \t]*\{/gm;
  for (const match of source.matchAll(declaration)) {
    const end = balancedGroupEnd(source, match.index + match[0].length - 1, "{", "}");
    if (end != null) names.add(match[1]);
  }
  return names;
}

/** Keep the optional delimiter and required group together as one native object. */
export function latexDelimitedCallAtoms(source, names) {
  if (!names?.size) return [];
  const atoms = [];
  for (const match of source.matchAll(/\\([A-Za-z@]+)/g)) {
    if (!names.has(match[1])) continue;
    let slashes = 0;
    for (let at = match.index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    if (slashes % 2) continue;
    let at = match.index + match[0].length;
    const gap = () => { while (/[ \t]/.test(source[at] || "\0")) at++; };
    gap();
    if (source[at] === "(") {
      const end = balancedGroupEnd(source, at, "(", ")");
      if (end == null) continue;
      at = end;
      gap();
    }
    if (source[at] !== "{") continue;
    const end = balancedGroupEnd(source, at, "{", "}");
    if (end == null || /[\r\n%]/.test(source.slice(match.index, end))) continue;
    atoms.push({ from: match.index, to: end, value: source.slice(match.index, end) });
  }
  return atoms;
}

/** Only the literal xparse token signature t+ m is recognized, without expansion. */
export function latexTokenDeclarations(source) {
  const names = new Set();
  const declaration = /^[ \t]*\\NewDocumentCommand[ \t]*\{\\([A-Za-z@]+)\}[ \t]*\{[ \t]*t\+[ \t]+m[ \t]*\}[ \t]*\{/gm;
  for (const match of source.matchAll(declaration)) {
    if (balancedGroupEnd(source, match.index + match[0].length - 1, "{", "}") != null) names.add(match[1]);
  }
  return names;
}

/** Bounded exotic syntax is one exact source object, never editable expansion text. */
export function latexSpecialCallAtoms(source, tokens = new Set()) {
  const atoms = [];
  const escaped = from => {
    let count = 0;
    while (from > 0 && source[--from] === "\\") count++;
    return count % 2 === 1;
  };
  const add = (from, to) => {
    if (to != null && !/[\r\n%]/.test(source.slice(from, to))) atoms.push({ from, to, value: source.slice(from, to) });
  };
  for (const match of source.matchAll(/\\csname\b[ \t]*[A-Za-z0-9@ :.-]+\\endcsname\b/g)) {
    if (!escaped(match.index)) add(match.index, match.index + match[0].length);
  }
  for (const match of source.matchAll(/\{\\global[ \t]*\\def[ \t]*\\[A-Za-z@]+[ \t]*\{/g)) {
    if (escaped(match.index)) continue;
    const bodyEnd = balancedGroupEnd(source, match.index + match[0].length - 1, "{", "}");
    if (bodyEnd != null && source[bodyEnd] === "}") add(match.index, bodyEnd + 1);
  }
  for (const match of source.matchAll(/\\([A-Za-z@]+)(\+?)[ \t]*\{/g)) {
    if (escaped(match.index) || !tokens.has(match[1])) continue;
    const end = balancedGroupEnd(source, match.index + match[0].length - 1, "{", "}");
    add(match.index, end);
  }
  return atoms.sort((left, right) => left.from - right.from);
}
