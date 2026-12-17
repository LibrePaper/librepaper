import { balancedGroupEnd } from "../prosemirror/inline-scanner.js";
import { latexCodeEnvironmentPattern, latexEnvironment } from "../prosemirror/advanced.js";

// Argument shapes: "m" is a mandatory {...}, "o" an optional [...] that TeX also
// finds after a line end, "a" an optional [...] only when it touches what precedes it.
const theorems = ["theorem", "lemma", "proof", "proposition", "corollary", "definition", "remark", "example", "claim", "conjecture", "assumption"];
const shapes = new Map(/** @type {[string, string][]} */ ([
  ...["center", "flushleft", "flushright", "verse", "landscape", "fullwidth", "acknowledgments", "appendices", "frontmatter", "keyword", "IEEEkeywords"].map(name => [name, ""]),
  ...["document", "abstract", "quote", "quotation", "ltgexample", "LTXexample"].map(name => [name, "a"]),
  ...theorems.flatMap(name => [[name, "o"], [`${name}*`, "o"]]),
  ["refsection", "o"], ["mdframed", "o"], ["tcolorbox", "o"],
  ["minipage", "ooom"], ["multicols", "moo"], ["multicols*", "moo"],
  ["letter", "m"], ["spacing", "m"], ["otherlanguage", "om"], ["adjustwidth", "mm"], ["adjustwidth*", "mm"],
]));
// These were containers before this module and stay so, whatever they hold.
const established = new Set(["theorem", "lemma", "proof", "quote", "quotation", "abstract", "document"]);
const fixedMeaning = new Set([...established, "ltgexample", "LTXexample"]);
const lists = new Set(["itemize", "enumerate"]);

const inlineCode = /\\(?:verb\*?|lstinline\*?(?:\[[^\]\n]*\])?|mintinline(?:\[[^\]\n]*\])?\{[^{}\n]*\})(?:\{[^{}\n]*\}|([^\sA-Za-z*{[])[^\n]*?\1)/;
const inlineCodeAt = new RegExp(inlineCode.source, "y"), inlineCodes = new RegExp(inlineCode.source, "g");
const redefinition = /\\(?:lst)?(?:re)?(?:new|New|Renew|Provide|Declare|Define)[A-Za-z]*(?:nvironment|tcolorbox|tcblisting|tcbtheorem|theoremenv)\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g;
const hidden = (comments, at) => [...comments].some(([from, to]) => from <= at && at < to);

/** End of the \verb, \lstinline or \mintinline call at an offset, or null. */
export function inlineCodeEnd(source, at, limit) {
  inlineCodeAt.lastIndex = at;
  const end = at + (inlineCodeAt.exec(source)?.[0].length || 0);
  return end > at && end <= limit ? end : null;
}

/** What TeX skips before an argument: blanks, comments and at most one line end. */
function gapEnd(source, at) {
  const gap = /(?:[ \t]|%[^\n]*\n)*(?:\r?\n(?:[ \t]|%[^\n]*\n)*)?/y;
  gap.lastIndex = at;
  return at + gap.exec(source)[0].length;
}

function argumentEnd(source, from) {
  if (source[from] === "{") return balancedGroupEnd(source, from, "{", "}");
  let depth = 0;
  for (let at = from; at < source.length; at++) {
    if (source[at] === "\\") at++;
    else if (source[at] === "{") {
      const end = balancedGroupEnd(source, at, "{", "}");
      if (end == null) return null;
      at = end - 1;
    } else if (source[at] === "[") depth++;
    else if (source[at] === "]" && --depth === 0) return at + 1;
  }
  return null;
}

/** Prose environments of one document, by name, with their argument shapes. */
export function proseEnvironments(source, comments) {
  const known = new Map(shapes);
  const token = new RegExp(`${inlineCode.source}|\\\\begin\\{([^{}]+)\\}|\\\\(newtheorem\\*?|declaretheorem)(?![A-Za-z@*])`, "g");
  for (let match; (match = token.exec(source));) {
    if (hidden(comments, match.index)) continue;
    if (match[2] && latexCodeEnvironmentPattern.test(match[0])) {
      const close = source.indexOf(`\\end{${match[2]}}`, token.lastIndex);
      if (close < 0) break;
      token.lastIndex = close;
    }
    if (!match[3]) continue;
    let at = gapEnd(source, token.lastIndex);
    if (match[3] === "declaretheorem" && source[at] === "[") at = gapEnd(source, argumentEnd(source, at) ?? at);
    const names = /\{([^{}\\#]+)\}/y;
    names.lastIndex = at;
    for (const name of names.exec(source)?.[1].split(",") || [])
      if (!latexCodeEnvironmentPattern.test(`\\begin{${name.trim()}}`)) known.set(name.trim(), "o");
  }
  // A document that gives a name its own meaning may have made it a code environment.
  for (const match of source.matchAll(redefinition)) if (!fixedMeaning.has(match[1])) known.delete(match[1]);
  return known;
}

/**
 * The complete environment at \begin. A broken one has only an end, at its next
 * literal closer, so its contents stay protected. Null leaves just the line.
 */
export function environmentAt(source, start, limit) {
  const opening = /\\begin\{([^{}]+)\}/y;
  opening.lastIndex = start;
  const name = opening.exec(source)?.[1];
  if (!name) return null;
  const env = latexEnvironment(source, start);
  if (env && env.end <= limit && !shownInCode(source, env.closeStart)) return env;
  if (name === "document") return null;
  const close = `\\end{${name}}`, found = source.indexOf(close, env ? env.end : start);
  return { end: found < 0 ? limit : Math.min(limit, found + close.length) };
}
function shownInCode(source, at) {
  const from = source.lastIndexOf("\n", at) + 1, newline = source.indexOf("\n", at);
  return [...source.slice(from, newline < 0 ? source.length : newline).matchAll(inlineCodes)]
    .some(match => from + match.index < at && at < from + match.index + match[0].length);
}

/** Where the body starts, and the last offset at which TeX would still read a "[" as an argument. */
function bodyOf(source, env, shape) {
  let body = env.openEnd, bracketTo = -1;
  for (const kind of shape) {
    const at = kind === "a" ? body : gapEnd(source, body);
    if (source[at] === (kind === "m" ? "{" : "[")) {
      const end = argumentEnd(source, at);
      if (end == null || end > env.closeStart) return null;
      body = end; bracketTo = -1;
    } else if (kind === "m") return null;
    else bracketTo = at;
  }
  return { body, bracketTo };
}

/** Does a field lie inside an environment that must stay protected, such as code opened in mid-line? */
function exposesProtected(source, from, to, { fields, mark, comments, environments }) {
  for (const match of source.slice(from, to).matchAll(/\\begin\{([^{}]+)\}/g)) {
    const name = match[1], start = from + match.index;
    if (environments.has(name) || lists.has(name) || hidden(comments, start)) continue;
    const { end } = environmentAt(source, start, to) ?? { end: to };
    if (fields.slice(mark).some(field => field.from < end && field.to > start && !(name === "tabular" && field.kind === "cell"))) return true;
  }
  return false;
}

/** Children of a prose environment, or null when it must stay one protected object. */
export function proseChildren(source, env, { fields, comments, environments, blocks, prose }) {
  const opened = bodyOf(source, env, environments.get(env.environment));
  if (!opened) return null;
  const { body, bracketTo } = opened, mark = fields.length;
  const children = blocks(body, env.closeStart);
  if (!established.has(env.environment)) {
    const text = source.slice(body, env.closeStart);
    if (!children.length && !text.trim()) {
      const line = body + (/^[ \t]*\r?\n/.exec(text)?.[0].length || 0);
      children.push(prose(line, line));
    }
    // Without prose, as around a lone image or formula, one object reads better.
    if (text.trim() && !fields.slice(mark).some(field => field.text.trim()) || exposesProtected(source, body, env.closeStart, { fields, mark, comments, environments })) {
      fields.length = mark;
      return null;
    }
  }
  if (fields[mark]?.from <= bracketTo) fields[mark].bracket = true;
  return children;
}
