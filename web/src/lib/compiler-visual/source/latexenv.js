import { escapeAt } from "../../prosemirror-shared/escapes.js";
import { balancedGroupEnd } from "../../prosemirror-shared/inline-scanner.js";
import { latexCodeEnvironmentPattern, latexEnvironment } from "../../prosemirror-shared/advanced.js";
import { overlayEnd } from "./latex.js";

// Argument shapes: "m" is a mandatory {...}, "o" an optional [...] that TeX also
// finds after a line end, "a" an optional [...] only when it touches what precedes it.
// "d" is an optional Beamer overlay <...>. "t" is a mandatory title {...}, "T" an optional one.
const theorems = ["theorem", "lemma", "proof", "proposition", "corollary", "definition", "remark", "example", "claim", "conjecture", "assumption"];
const shapes = new Map(/** @type {[string, string][]} */ ([
  ...["center", "flushleft", "flushright", "verse", "landscape", "fullwidth", "acknowledgments", "appendices", "frontmatter", "keyword", "IEEEkeywords", "mindflow"].map(name => [name, ""]),
  ...["document", "abstract", "quote", "quotation", "ltgexample", "LTXexample"].map(name => [name, "a"]),
  ...theorems.flatMap(name => [[name, "o"], [`${name}*`, "o"]]),
  ["refsection", "o"], ["mdframed", "o"], ["tcolorbox", "o"],
  ["minipage", "ooom"], ["multicols", "moo"], ["multicols*", "moo"],
  ["letter", "m"], ["spacing", "m"], ["otherlanguage", "om"], ["adjustwidth", "mm"], ["adjustwidth*", "mm"],
]));
// Only in Beamer, where most arguments may have an overlay on either side.
const beamerShapes = new Map(/** @type {[string, string][]} */ ([
  ["frame", "dooTT"], ["frame*", "dooTT"], ["columns", "do"], ["column", "domd"], ["beamercolorbox", "om"], ["overlayarea", "mm"],
  ...["block", "alertblock", "exampleblock"].map(name => [name, "dtd"]),
  ...["actionenv", "onlyenv", "uncoverenv", "visibleenv", "invisibleenv", "verse"].map(name => [name, "d"]),
  ...["quote", "quotation", "abstract"].map(name => [name, "da"]),
]));
const beamerClass = /^\s*(?:(?:ctex)?beamer|beamerarticle)\s*$/;
// These were containers before this module and stay so, whatever they hold.
const established = new Set(["theorem", "lemma", "proof", "quote", "quotation", "abstract", "document"]);
const fixedMeaning = new Set([...established, "ltgexample", "LTXexample"]);
const lists = new Set(["itemize", "enumerate", "description",
  ...["compact", "inpara", "aspara"].flatMap(prefix => ["item", "enum", "desc"].map(suffix => prefix + suffix))]);

const inlineCode = /\\(?:verb\*?|lstinline\*?(?:\[[^\]\n]*\])?|mintinline(?:\[[^\]\n]*\])?\{[^{}\n]*\})(?:\{[^{}\n]*\}|([^\sA-Za-z*{[])[^\n]*?\1)/;
const inlineCodeAt = new RegExp(inlineCode.source, "y"), inlineCodes = new RegExp(inlineCode.source, "g");
const redefinition = /\\(?:lst)?(?:re)?(?:new|New|Renew|Provide|Declare|Define)[A-Za-z]*(?:nvironment|tcolorbox|tcblisting|tcbtheorem|theoremenv)\*?(?:<>)?\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g;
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

function bracketEnd(source, from) {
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
  const known = new Map(shapes), declared = new Set();
  for (const name of lists) known.set(name, "list");
  let beamer = false, classed = false, framed = false;
  const token = new RegExp(`${inlineCode.source}|\\\\begin\\{([^{}]+)\\}|\\\\(newtheorem\\*?|declaretheorem)(?![A-Za-z@*])|\\\\(documentclass|usepackage)\\s*(?:\\[[^\\]]*\\]\\s*)?\\{([^{}]+)\\}`, "g");
  for (let match; (match = token.exec(source));) {
    if (hidden(comments, match.index)) continue;
    if (match[2] && latexCodeEnvironmentPattern.test(match[0])) {
      const close = source.indexOf(`\\end{${match[2]}}`, token.lastIndex);
      if (close < 0) break;
      token.lastIndex = close;
    }
    framed ||= match[2] === "frame"; classed ||= match[4] === "documentclass";
    if (match[5]?.split(",").some(name => beamerClass.test(name))) beamer = true;
    if (!match[3]) continue;
    let at = gapEnd(source, token.lastIndex);
    if (match[3] === "declaretheorem" && source[at] === "[") at = gapEnd(source, bracketEnd(source, at) ?? at);
    const names = /\{([^{}\\#]+)\}/y;
    names.lastIndex = at;
    for (const name of names.exec(source)?.[1].split(",") || [])
      if (!latexCodeEnvironmentPattern.test(`\\begin{${name.trim()}}`)) declared.add(name.trim());
  }
  for (const name of declared) known.set(name, "o");
  // A file without a class is a part of some document. A frame in it can only be Beamer's.
  if (beamer || framed && !classed) {
    for (const [name, shape] of beamerShapes) known.set(name, shape);
    for (const name of [...theorems, ...declared]) known.set(name, "dod");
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

/** Where the body starts, its titles, and the openers that TeX would still read as an argument, up to an offset. */
function bodyOf(source, env, shape, closeGroup) {
  const titles = [];
  let body = env.openEnd, openers = [];
  for (const kind of shape) {
    const at = kind === "a" ? body : gapEnd(source, body);
    const open = kind === "d" ? "<" : kind === "o" || kind === "a" ? "[" : "{";
    if (source[at] !== open) {
      if (kind === "m" || kind === "t") return null;
      // A typed "{" is escaped, so it needs no guard.
      if (open !== "{") openers.push([open, at]);
      continue;
    }
    const end = open === "{" ? closeGroup(at) : open === "<" ? overlayEnd(source, at) : bracketEnd(source, at);
    if (end == null || end > env.closeStart) return null;
    if (kind === "t" || kind === "T") titles.push({ from: at + 1, to: end - 1 });
    body = end; openers = [];
  }
  return { body, titles, openers };
}
function guard(field, openers) {
  const held = field?.id ? openers.filter(([open, at]) => field.from <= at && !field.text.trimStart().startsWith(open)) : [];
  if (held.length) field.bracket = held.map(([open]) => open).join("");
}

// Keep the line breaks and indentation before the next item or closing command out of the field.
function itemContentEnd(source, body, limit) {
  const content = source.slice(body, limit);
  const trailing = /(?:^|\r?\n)[ \t\r\n]*$/.exec(content);
  return body + (trailing?.index ?? content.length);
}

/** Items of a list, or null. Labels are literal fields, or with "reference" protected. In Beamer the overlay of an item belongs to its protected marker. */
export function listItems(source, from, to, environments, prose, labels = /** @type {boolean | "reference"} */ (false), tasks = false) {
  const beamer = environments.has("frame");
  const items = [...source.slice(from, to).matchAll(beamer ? /\\item(?![A-Za-z@])[ \t]*(?:<[^<>\r\n]*>[ \t]*)?/g : /\\item(?![A-Za-z@])[ \t]*/g)];
  if (!items.length || source.slice(from, from + items[0].index).trim()) return null;
  const children = items.map((item, index) => {
    let body = from + item.index + item[0].length;
    const at = gapEnd(source, body), limit = from + (items[index + 1]?.index ?? to - from);
    // The empty group prevents TeX from reading the checkbox as an optional item label.
    const head = tasks && /^\{\}[ \t]+\[([ xX/-])\](?=[ \t\r\n]|$)/.exec(source.slice(body, limit));
    if (head) {
      const task = { box: head[1], boxAt: body + head[0].length - 2 };
      body += head[0].length;
      while (body < limit && /[ \t]/.test(source[body])) body++;
      const contentTo = itemContentEnd(source, body, limit);
      return { ...prose(body, contentTo, "item"), from: from + item.index, to: limit, task };
    }
    let label = null;
    if (labels && source[at] === "[") {
      const end = bracketEnd(source, at);
      if (end == null || end > limit) return null;
      label = { kind: "opaque", from: at, to: end, text: source.slice(at, end), optionEnd: true };
      body = end;
      while (/[ \t]/.test(source[body] || "")) body++;
    }
    let literal = Boolean(label) && labels !== "reference";
    for (let scan = label?.from + 1; literal && scan < label.to - 1; scan++) {
      const escaped = escapeAt(source, scan, "latex");
      if (escaped && escaped.to <= label.to - 1) scan = escaped.to - 1;
      else if (/[\\{}%$&#^~\[\]\r\n]/.test(source[scan])) literal = false;
    }
    const literalLabel = literal ? prose(label.from + 1, label.to - 1, "item").inline : null;
    if (literalLabel) {
      for (const field of literalLabel) field.option = true;
      if (literalLabel.length) literalLabel.at(-1).optionEnd = true;
    }
    const contentTo = itemContentEnd(source, body, limit);
    const block = { ...prose(body, contentTo, "item", { marker: source.slice(from + item.index, body) }), from: from + item.index, to: limit };
    guard(block.inline[0], beamer ? [["[", at], ["<", at]] : [["[", body]]);
    if (label) {
      // A new description item needs a new label, not a copy of this one.
      for (const field of block.inline) delete field.marker;
      block.inline.unshift(...(literalLabel || [label]));
      block.extents = [{ from: label.from, to: label.to, bodyFrom: label.from + 1, bodyTo: label.to - 1 }];
    }
    return block;
  });
  return children.every(Boolean) ? children : null;
}

export const embeddedBodySafe = text => !/\\(?:begin|end|if[A-Za-z@]*|else|fi)(?![A-Za-z@])/.test(text);

/** Literal, standalone Markdown environment body, without configurable options. */
export function markdownBody(source, env, start) {
  if (env.environment !== "markdown" || source.slice(source.lastIndexOf("\n", start - 1) + 1, start).trim() ||
      /\\(?:(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment)\*?\s*\{markdown\}|\\(?:def|gdef|edef|xdef|let)\s*\\(?:end)?markdown(?![A-Za-z@])/.test(source)) return null;
  const opening = /^[ \t]*\r?\n/.exec(source.slice(env.openEnd));
  const to = source.lastIndexOf("\n", env.closeStart - 1) + 1;
  if (!opening || source.slice(to, env.closeStart).trim() || !/^[ \t]*(?:\r?\n|$)/.test(source.slice(env.end))) return null;
  const from = env.openEnd + opening[0].length;
  if (from > to || !embeddedBodySafe(source.slice(from, to))) return null;
  return { from, to };
}

/** Does a field lie inside an environment that must stay protected, such as code opened in mid-line? */
function exposesProtected(source, from, to, { fields, mark, comments, environments }) {
  for (const match of source.slice(from, to).matchAll(/\\begin\{([^{}]+)\}/g)) {
    const name = match[1], start = from + match.index;
    if (environments.has(name) || hidden(comments, start)) continue;
    // A float that starts its line was read as a block, which exposes only its caption and cells.
    // Environments inside it are still checked here.
    if (/^(?:figure|table|threeparttable|tablenotes|algorithm)\*?$/.test(name) && !source.slice(source.lastIndexOf("\n", start - 1) + 1, start).trim()) continue;
    const env = environmentAt(source, start, to), end = env?.end ?? to, table = /^(?:tabular[*xy]?|longtable)$/.test(name);
    const region = env?.environment === "markdown" ? markdownBody(source, env, start) : null;
    if (fields.slice(mark).some(field => field.from < end && field.to > start && !(table && field.kind === "cell") &&
        !(region && field.codec === "embedded" && field.region?.from === region.from && field.from >= region.from && field.to <= region.to))) return true;
  }
  return false;
}

/** Children of a prose environment, or null when it must stay one protected object. */
export function proseChildren(source, env, { fields, comments, environments, blocks, prose, inline, closeGroup }) {
  const opened = bodyOf(source, env, environments.get(env.environment), closeGroup);
  if (!opened) return null;
  const { body, titles, openers } = opened, mark = fields.length, text = source.slice(body, env.closeStart);
  const heads = titles.map(({ from, to }) => ({ kind: "metadata", from, to, inline: inline(from, to, "cell") }));
  // The indentation of \end is not a blank paragraph.
  const indent = established.has(env.environment) ? 0 : /\n([ \t]*)$/.exec(text)?.[1].length || 0;
  const first = fields.length, children = blocks(body, env.closeStart - indent);
  if (!established.has(env.environment)) {
    if (!children.length && !text.trim()) {
      const line = body + (/^[ \t]*\r?\n/.exec(text)?.[0].length || 0);
      children.push(prose(line, line));
    }
    // Without prose, as around a lone image or formula, one object reads better.
    if (text.trim() && !fields.slice(mark).some(field => field.text.trim()) || exposesProtected(source, env.openEnd, env.closeStart, { fields, mark, comments, environments })) {
      fields.length = mark;
      return null;
    }
  }
  guard(fields[first], openers);
  return [...heads, ...children];
}
