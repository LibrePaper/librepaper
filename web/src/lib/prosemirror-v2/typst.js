import { coverTypstLinks } from "../prosemirror-shared/inline-scanner.js";
import { statement, typstScanner, typstTableAt } from "./typsttable.js";
import { styleMark } from "../prosemirror-shared/styles.js";
import { typstStringRuns } from "./typst-string.js";
import { figureWidth } from "../prosemirror-shared/figure-width.js";
const pairs = { "(": ")", "[": "]", "{": "}" };
const name = /^[\p{L}_][\p{L}\p{N}_-]*/u;
const label = /^<[\p{L}\p{N}_][\p{L}\p{N}_.:-]*>/u;
const shorthand = [["---", "—"], ["--", "–"], ["...", "…"], ["-?", "\u00ad"], ["~", "\u00a0"]];

/** End of the `(`, `[` or `{` group at `from`, or null when it is malformed or runs past `limit`. */
export function groupEnd(source, from, limit, comments) {
  return from < limit && pairs[source[from]] ? typstScanner(source, limit, comments).groupEnd(from) : null;
}
function labelEnd(source, from, limit) {
  const gap = /^[ \t]*(?:\r?\n[ \t]*)?/.exec(source.slice(from, limit))[0].length;
  const match = label.exec(source.slice(from + gap, limit));
  return match ? from + gap + match[0].length : from;
}
function expressionEnd(source, from, limit, comments) {
  if (from >= limit) return from;
  let at = from;
  const first = name.exec(source.slice(at, limit));
  if (first) at += first[0].length;
  else if (!pairs[source[at]]) return from;
  for (; at < limit;) {
    if (pairs[source[at]]) {
      const end = groupEnd(source, at, limit, comments);
      if (end == null) return null;
      at = end; continue;
    }
    if (source[at] === ".") {
      const member = name.exec(source.slice(at + 1, limit));
      if (member) { at += 1 + member[0].length; continue; }
    }
    break;
  }
  return at;
}

/** One native Typst token, without consuming following ordinary punctuation. */
export function typstTokenAt(source, from, limit, comments = new Map()) {
  const rest = source.slice(from, limit), char = source[from];
  if (char === "$") {
    let quoted = false;
    for (let at = from + 1; at < limit; at++) {
      if (source[at] === "\\") { at++; continue; }
      if (comments.has(at) && !quoted) { at = comments.get(at) - 1; continue; }
      if (source[at] === '"') { quoted = !quoted; continue; }
      if (!quoted && source[at] === "$") return { kind: "opaque", to: labelEnd(source, at + 1, limit), contentTo: at + 1 };
    }
    return null;
  }
  const ownLabel = label.exec(rest);
  if (ownLabel) return { kind: "hidden", to: from + ownLabel[0].length };
  for (const [spelling, value] of shorthand) if (rest.startsWith(spelling)) return { kind: "literal", to: from + spelling.length, value };
  if (char === "@") {
    const ref = /^@[\p{L}\p{N}_][\p{L}\p{N}_.:-]*/u.exec(rest);
    if (!ref) return null;
    let to = from + ref[0].replace(/[.:]+$/, "").length;
    if (to < limit && source[to] === "[") to = groupEnd(source, to, limit, comments) ?? to;
    return { kind: "opaque", to };
  }
  if (char === "#") {
    // A link, or a known text call, whose one trailing `[body]` ends the expression: arguments stay protected.
    const word = /^#([A-Za-z_][\w-]*)/.exec(rest)?.[1], open = from + 1 + (word?.length ?? 0);
    statement.lastIndex = from + 1;
    if (word !== "context" && statement.test(source)) { // Control flow and definitions are code, never text.
      const end = typstScanner(source, limit, comments).tokenEnd(from, "[") ?? limit;
      return { kind: "opaque", to: end < limit && source[end] === ";" ? end + 1 : end };
    }
    if (word === "link" || bodyCalls.has(word)) {
      const args = source[open] === "(" ? groupEnd(source, open, limit, comments) : null, at = args ?? open;
      const target = args == null ? "" : source.slice(open + 1, args - 1).trim();
      const ready = word === "link" ? args != null && (label.test(target) || /^"[^"\\\r\n]*"$/.test(target)) : source[open] !== "(" || args != null;
      const end = ready && at < limit && source[at] === "[" ? groupEnd(source, at, limit, comments) : null;
      const chained = end != null && end < limit && (pairs[source[end]] || source[end] === "." && name.test(source[end + 1] || ""));
      // A blank line, or a list or heading marker at a line start, would make the body more than prose.
      const words = end != null && (at + 2 === end && word !== "box" || hasText(source, at + 1, end - 1, comments));
      if (words && !chained && !/\n[ \t]*\r?\n|(?:^|\n)[ \t]*(?:[-+] |=+ |\/ |\d+[.)] )/.test(source.slice(at + 1, end - 1))) {
        const stop = end < limit && source[end] === ";" ? end + 1 : end;
        return { kind: "prose", bodyFrom: at + 1, bodyTo: end - 1, to: labelEnd(source, stop, limit) };
      }
    }
    let to;
    if (/^#context\b/.test(rest)) {
      const start = from + /^#context[ \t\r\n]*/.exec(rest)[0].length;
      to = expressionEnd(source, start, limit, comments);
    } else to = expressionEnd(source, from + 1, limit, comments);
    if (to == null) return null;
    if (to <= from + 1) return { kind: "opaque", to: from + 1 };
    if (to < limit && source[to] === ";") to++;
    // Label syntax belongs to the element produced by the invocation.
    return { kind: "opaque", to: labelEnd(source, to, limit), contentTo: to };
  }
  if (char === "\\" && /^[ \t]*(?:\r?\n|$)/.test(rest.slice(1))) return { kind: "hidden", to: from + 1 };
  if (char === ":" && /^[ \t]*\/[^:\r\n]*$/.test(coverTypstLinks(source.slice(source.lastIndexOf("\n", from - 1) + 1, from)))) {
    return { kind: "hidden", to: from + 1 };
  }
  if (char === "\n" || from === 0 || source[from - 1] === "\n") {
    const marker = /^(?:\r?\n)?[ \t]*(?:[-+] |\/ +)/.exec(rest);
    if (marker) return { kind: "hidden", to: from + marker[0].length };
  }
  return null;
}

/** Whether a body holds words, or a nested call that has some, not only other expressions and white space. */
function hasText(source, from, to, comments) {
  for (let at = from; at < to; at++) {
    if (comments.has(at)) { at = comments.get(at) - 1; continue; }
    const token = source[at] === "#" ? typstTokenAt(source, at, to, comments) : null;
    if (token?.bodyFrom != null) return true; // Its own check has passed already.
    if (token) at = token.to - 1;
    else if (/\S/.test(source[at])) return true;
  }
  return false;
}
function textArguments(source, from, to, comments) {
  const ranges = [], { tokenEnd } = typstScanner(source, to, comments); let start = from;
  for (let at = from; at < to; at = tokenEnd(at, "(")) {
    if (at == null) return null;
    if (source[at] === "," && !comments.has(at)) { ranges.push([start, at]); start = at + 1; }
  }
  if (source.slice(start, to).trim()) ranges.push([start, to]);
  return ranges.map(([from, to]) => {
    while (from < to && /\s/.test(source[from])) from++;
    while (to > from && /\s/.test(source[to - 1])) to--;
    return [from, to];
  });
}
function literalTextParts(source, from, to, comments, kind = "prose") {
  if (source[from] === "[" && groupEnd(source, from, to, comments) === to) return [{ from: from + 1, to: to - 1, kind, blocks: true }];
  if (source[from] === '"' && source[to - 1] === '"' && typstStringRuns(source, from + 1, to - 1)) return [{ from: from + 1, to: to - 1, kind, codec: "typst-string" }];
  if (source[from] === "(" && groupEnd(source, from, to, comments) === to) {
    const args = textArguments(source, from + 1, to - 1, comments);
    if (!args?.length) return null;
    const parts = args.map(([a, b]) => literalTextParts(source, a, b, comments, kind));
    return parts.every(Boolean) ? parts.flat() : null;
  }
  return null;
}
const textCalls = new Set(["align", "block", "quote", "text", "heading", "page", "pad", "move", "rotate", "scale", "skew", "underline", "overline", "strike", "highlight", "smallcaps", "emph", "strong", "super", "sub", "upper", "lower", "place", "rect", "ellipse", "circle", "square"]);
// A box is inline content; at a line start it would become a block, so only the inline scanner knows it.
const bodyCalls = new Set([...textCalls, "box"]);
const itemCalls = new Set(["terms", "enum", "list"]);

/** Content bodies of one `family.item[..]` argument, or null unless it is exactly that call: the number of an enum item stays code. */
function itemBodies(source, a, b, family, comments) {
  const head = new RegExp(`^${family}\\.item(?![\\w-])`).exec(source.slice(a, b));
  if (!head && (family === "terms" || source[a] !== "[")) return null;
  let at = a + (head?.[0].length ?? 0);
  if (family === "enum" && source[at] === "(") at = groupEnd(source, at, b, comments) ?? b;
  const bodies = [];
  for (let end; source[at] === "[" && (end = groupEnd(source, at, b, comments)) != null; at = end) bodies.push([at + 1, end - 1]);
  return at === b && bodies.length === (family === "terms" ? 2 : 1) && bodies.every(([x, y]) => x === y || hasText(source, x, y, comments)) ? bodies : null;
}

/** Literal text-bearing fields of known Typst calls; all other arguments stay native. */
export function typstTextBlockAt(source, from, limit, comments = new Map()) {
  const rest = source.slice(from, limit);
  const template = /^#show\s*:\s*[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*\.with\s*\(/.exec(rest);
  const call = /^#([A-Za-z_][\w-]*)/.exec(rest);
  if (!template && (!call || !textCalls.has(call[1]) && call[1] !== "figure" && call[1] !== "context" && !itemCalls.has(call[1]))) return null;
  let at = from + (template ? template[0].length - 1 : call[0].length), args = [];
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  if (source[at] === "(") {
    const end = groupEnd(source, at, limit, comments);
    if (end == null) return null;
    args = textArguments(source, at + 1, end - 1, comments);
    if (!args) return null;
    at = end;
  } else if (template || call[1] === "figure") return null;
  const parts = [];
  let image = null;
  if (template || call[1] === "figure") {
    const keys = template ? new Set(["title", "subtitle", "author", "authors", "abstract", "keywords", "index-terms", "funding", "figure-supplement"]) : new Set(["caption"]);
    const seen = new Set();
    for (const [a, b] of args) {
      const key = /^([A-Za-z_][\w-]*)\s*:\s*/.exec(source.slice(a, b));
      if (!key || !keys.has(key[1])) continue;
      if (seen.has(key[1])) return null;
      seen.add(key[1]);
      const kind = ["title", "subtitle"].includes(key[1]) ? "heading" : "prose";
      const role = kind === "heading" ? key[1] : ["author", "authors"].includes(key[1]) ? "author" : null;
      const literal = literalTextParts(source, a + key[0].length, b, comments, kind);
      if (literal) for (const part of literal) parts.push({ ...part, ...(role ? { role } : {}) });
    }
    if (call[1] === "figure") {
      image = typstFigureImage(source, args, comments);
      const positional = args.filter(([a, b]) => !/^[A-Za-z_][\w-]*\s*:/.test(source.slice(a, b)));
      if (positional.length === 1) {
        const [a, b] = positional[0];
        if (source[a] === "[" && groupEnd(source, a, b, comments) === b) parts.push({ from: a + 1, to: b - 1, kind: "prose", blocks: true });
        else {
          const table = typstTableAt(source, a, b, comments, true);
          if (table?.to === b) parts.push({ from: a, to: b, table });
        }
      }
      parts.sort((a, b) => a.from - b.from);
    }
  } else if (itemCalls.has(call[1])) {
    // Items with literal bodies; named arguments keep their bytes, and anything else keeps the whole call protected.
    for (const [a, b] of args) {
      if (/^[A-Za-z_][\w-]*\s*:/.test(source.slice(a, b))) continue;
      const bodies = itemBodies(source, a, b, call[1], comments);
      if (!bodies) return null;
      bodies.forEach(([from, to], index) => parts.push({ from, to, kind: "prose", blocks: call[1] !== "terms" || index === 1, item: { from: a, to: b } }));
    }
  } else {
    while (/[ \t\r\n]/.test(source[at] || "")) at++;
    if (source[at] === "[") {
      const end = groupEnd(source, at, limit, comments);
      if (end == null) return null;
      const mark = styleMark("typst", "#" + call[1] + "[");
      parts.push({ from: at + 1, to: end - 1, kind: "prose", blocks: !mark,
        ...(mark ? { mark, wrapper: { mark, from, to: end, bodyFrom: at + 1, bodyTo: end - 1 } } : {}) }); at = end;
    } else if (["text", "heading", "page"].includes(call[1]) && args.length) {
      const positional = args.flatMap(([a, b]) => {
        const named = /^([A-Za-z_][\w-]*)\s*:/.exec(source.slice(a, b));
        if (!named) return [[a, b]];
        if (named[1] !== "body" || call[1] === "text") return [];
        a += named[0].length; while (/\s/.test(source[a] || "")) a++;
        return [[a, b]];
      });
      if (positional.length !== 1 || call[1] !== "text" && !["[", '"'].includes(source[positional[0][0]])) return null;
      const literal = literalTextParts(source, ...positional[0], comments);
      if (literal) parts.push(...literal);
    }
  }
  if (!parts.length || ["heading", "page", ...itemCalls].includes(call?.[1]) && (source[at] === "." || source[at] === "[" || source[at] === "(")) return null;
  return { to: labelEnd(source, at, limit), role: template ? "template" : call[1] === "figure" || call[1] === "quote" ? call[1] : "text", parts, ...(image ? { image } : {}) };
}

/** The figure's single positional argument, when it is one image("literal-path", width: ...) call. */
function typstFigureImage(source, args, comments) {
  const named = (range) => /^[A-Za-z_][\w-]*\s*:/.test(source.slice(...range));
  const positional = args.filter(range => !named(range));
  if (positional.length !== 1) return null;
  const [from, to] = positional[0];
  const call = /^image\s*\(/.exec(source.slice(from, to));
  if (!call) return null;
  const open = from + call[0].length - 1;
  if (groupEnd(source, open, to, comments) !== to) return null;
  const inner = textArguments(source, open + 1, to - 1, comments);
  if (!inner) return null;
  const values = inner.filter(range => !named(range));
  const path = values.length === 1 ? source.slice(...values[0]) : "";
  if (!/^"[^"\\\r\n]*"$/.test(path)) return null;
  const widths = inner.filter(([a, b]) => /^width\s*:/.test(source.slice(a, b)));
  if (widths.length > 1) return null;
  const argument = widths.length ? source.slice(...widths[0]) : "";
  return { path: path.slice(1, -1), width: figureWidth({ format: "typst", raw: `image(${argument})` }) };
}
