import { scanUnknownInline, balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { coverTypstBareUrls } from "./typst-inline-objects.js";

// Standard Typst functions keep their own handling, or stay objects. `enum`
// and `list` are accepted without a declaration: their literal items are prose.
const standardNames = new Set([
  "text", "strong", "emph", "underline", "overline", "strike", "highlight", "smallcaps", "sub", "super", "raw", "link",
  "footnote", "cite", "ref", "quote", "heading", "par", "block", "box", "align", "columns", "colbreak", "pagebreak",
  "h", "v", "stack", "grid", "table", "figure", "image", "rect", "square", "circle", "ellipse", "line", "path",
  "polygon", "curve", "place", "pad", "move", "rotate", "scale", "skew", "hide", "repeat", "math", "equation",
  "bibliography", "outline", "title", "document", "page", "terms", "lorem", "smartquote", "linebreak", "parbreak",
  "counter", "state", "query", "locate", "here", "measure", "layout", "context", "set", "show", "let", "import",
  "include", "for", "while", "if", "else", "return", "break", "continue", "upper", "lower", "numbering", "metadata",
  "emoji", "sym", "calc", "datetime", "eval", "panic", "assert", "type", "str", "int", "float", "array", "dictionary",
]);
// Theorem-like calls stay protected unless a local wrapper proves their shape.
const theoremNames = new Set([
  "assumption", "theorem", "proof", "lemma", "proposition", "corollary", "definition", "example", "remark",
]);
const callHead = /[ \t]*#([A-Za-z_][\w-]*)/y;
// Declarations, imports, raw blocks and comments (a URL's `//` is excluded) cannot sit inside a call.
const unsafeCall = /```|#(?:let|set|show|import|include|if|for|while)\b|#\{|(?<!:)\/\/|\/\*/;
// A scope body may use `#set`, but not declarations, imports, raw blocks or code blocks.
const unsafeScope = /```|#(?:let|show|import|include)\b|#\{/;

function escapedAt(source, at) {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

function safeInlineArgs(name, args) {
  if (name === "rotate") return /^\s*[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|rad|turn)(?:\s*,\s*reflow:\s*(?:true|false))?\s*$/.test(args);
  if (name === "link") return /^\s*(?:"(?:[^"\\]|\\.)*"|<[A-Za-z_][\w:.-]*>)\s*$/.test(args);
  if (name === "box") {
    const parts = args.split(",").map(part => /^\s*(width|height|stroke)\s*:\s*((?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px|%))\s*$/.exec(part));
    return parts.length > 0 && parts.every(Boolean) && new Set(parts.map(part => part[1])).size === parts.length;
  }
  return false;
}

/** Bounded inline literal wrappers and directly editable box content. */
export function scanTypstInlineObjects(source) {
  const found = [];
  const pattern = /#(box|rotate|link)\b/g;
  for (const match of source.matchAll(pattern)) {
    const from = match.index;
    if (escapedAt(source, from)) continue;
    let cursor = from + match[0].length;
    if (source[cursor] !== "(") continue;
    const argsEnd = balancedGroupEnd(source, cursor, "(", ")");
    if (argsEnd == null) continue;
    const args = source.slice(cursor + 1, argsEnd - 1);
    if (!safeInlineArgs(match[1], args)) continue;
    cursor = argsEnd;
    while (/[ \t]/.test(source[cursor] || "")) cursor++;
    if (source[cursor] !== "[") continue;
    const end = markupGroupEnd(source, cursor);
    if (end == null) continue;
    const body = source.slice(cursor + 1, end - 1);
    if (/[#@$`]|\/\/|\/\*/.test(body)) continue;
    if (match[1] === "box") {
      if (!body.trim()) {
        found.push({ from, to: end, inlineObjectAtom: true, value: source.slice(from, end) });
        continue;
      }
    }
    if (!/[\p{L}\p{N}]/u.test(body)) continue;
    // Plain links already have a dedicated source-preserving parser.
    if (match[1] === "link" && !/[\r\n*_]/.test(body)) continue;
    found.push({
      from, to: end, inlineObjectWrapper: true, name: match[1], args,
      bodyFrom: cursor + 1, bodyTo: end - 1,
      sourceOpen: source.slice(from, cursor + 1), sourceClose: "]",
      destination: match[1] === "link" ? /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(args)?.[1] || "" : "",
    });
  }
  return found;
}

export function isTypstEmptyBoxAtom(source) {
  const [item] = scanTypstInlineObjects(source);
  return item?.inlineObjectAtom && item.from === 0 && item.to === source.length;
}

// Content brackets are markup, so quotes are text here and do not hide a bracket.
export function markupGroupEnd(source, start) {
  let depth = 0;
  for (let at = start; at < source.length; at++) {
    if (source[at] === "\\") { at++; continue; }
    if (source[at] === "[") depth++;
    else if (source[at] === "]" && --depth === 0) return at + 1;
  }
  return null;
}

function stringEnd(source, start) {
  let at = start + 1;
  while (at < source.length && source[at] !== '"') at += source[at] === "\\" ? 2 : 1;
  return at + 1;
}

let nonCodeCache = { source: null, spans: [] };
// Strings, comments and raw text cannot open a scope. Markup quotes can only
// make a scope decline here, never be taken for one.
function nonCodeSpans(source) {
  if (nonCodeCache.source === source) return nonCodeCache.spans;
  const spans = [], plain = coverTypstBareUrls(source);
  for (let at = 0; at < source.length; at++) {
    const char = plain[at];
    let to = null;
    if (char === "\\") { at++; continue; }
    if (plain.startsWith("//", at)) {
      const newline = source.indexOf("\n", at);
      to = newline < 0 ? source.length : newline;
    } else if (plain.startsWith("/*", at)) {
      const close = source.indexOf("*/", at + 2);
      to = close < 0 ? source.length : close + 2;
    } else if (char === '"') {
      to = Math.min(stringEnd(source, at), source.length);
    } else if (char === "`") {
      let run = 0;
      while (source[at + run] === "`") run++;
      const close = source.indexOf("`".repeat(run), at + run);
      to = close < 0 ? source.length : close + run;
    }
    if (to == null) continue;
    spans.push([at, to]);
    at = to - 1;
  }
  nonCodeCache = { source, spans };
  return spans;
}

function inNonCode(source, at) {
  return nonCodeSpans(source).some(([from, to]) => from <= at && at < to);
}

function hasHashName(line) {
  for (const match of line.matchAll(/#[A-Za-z_]/g)) if (!escapedAt(line, match.index)) return true;
  return false;
}

// Net count of open brackets on a line, ignoring escapes and quoted strings.
function netOpenBrackets(line) {
  const code = line.replace(/\\./g, "").replace(/"[^"]*"/g, "");
  let net = 0;
  for (const char of code) {
    if ("([{".includes(char)) net++;
    else if (")]}".includes(char)) net--;
  }
  return net;
}

// A multi-line body is simple prose only when no line starts a nested call,
// every line with a call closes its own brackets, and math does not cross
// lines. A scope may start lines with `#set` that close on their own line.
function nestedBodyUnsafe(body, scope) {
  if (!body.includes("\n")) return false;
  return body.split("\n").some(line => {
    const dollars = line.replace(/\\./g, "").split("$").length - 1;
    if (dollars % 2) return true;
    if (!hasHashName(line)) return false;
    if (netOpenBrackets(line) !== 0) return true;
    return /^[ \t]*#[A-Za-z_]/.test(line) && !(scope && /^[ \t]*#set\b/.test(line));
  });
}

/**
 * Names declared as `#let name(...)` at the start of a line. Only calls to these
 * names (and `enum`, `list`) become editable content calls. Commented lines and
 * `#let name = ...` do not count.
 */
export function typstFunctionDeclarations(source) {
  return new Set([...source.matchAll(/^[ \t]*#let[ \t]+([A-Za-z_][\w-]*)[ \t]*\(/gm)].map(match => match[1]));
}

/**
 * Shape of a call that stands alone on its line(s): `#name(args)[a]` or
 * adjacent `[a][b]` groups, with nothing but spaces after. Applies no name
 * policy, so renderBlock can count groups without the declaration set. Returns
 * the name, the arguments text, the offset just past the last `]` and each
 * group's text range, or null.
 */
export function scanContentCall(source, at = 0) {
  callHead.lastIndex = at;
  const head = callHead.exec(source);
  if (!head || source[callHead.lastIndex] === ".") return null;
  const name = head[1];
  let cursor = callHead.lastIndex;
  let args = "";
  if (source[cursor] === "(") {
    const end = balancedGroupEnd(source, cursor, "(", ")");
    if (end == null) return null;
    args = source.slice(cursor + 1, end - 1);
    cursor = end;
  }
  const contents = [];
  while (source[cursor] === "[") {
    const end = markupGroupEnd(source, cursor);
    if (end == null) return null;
    contents.push({ from: cursor + 1, to: end - 1 });
    cursor = end;
  }
  if (!contents.length) return null;
  const end = cursor;
  while (source[cursor] === " " || source[cursor] === "\t") cursor++;
  if (cursor < source.length && source[cursor] !== "\n" && source[cursor] !== "\r") return null;
  // Typst quotes inside code are strings, so a bracket inside one would unbalance the call.
  if (unsafeCall.test(coverTypstBareUrls(source.slice(at, end))) || /"[^"\n]*[[\]][^"\n]*"/.test(args)) return null;
  for (const { from, to } of contents) {
    const body = coverTypstBareUrls(source.slice(from, to));
    if (!/[\p{L}\p{N}]/u.test(body) || contents.length > 1 && /[\r\n]/.test(body) || nestedBodyUnsafe(body, false)) return null;
  }
  return { name, args, end, contents };
}

/**
 * A call whose name is declared locally (or is `enum` or `list`) and whose
 * shape is scanContentCall's. Standard, theorem-like and proven-wrapper names
 * are excluded here, because they keep their own handling.
 */
export function typstContentCall(source, at = 0, declared = new Map(), functions = new Set()) {
  callHead.lastIndex = at;
  const name = callHead.exec(source)?.[1];
  if (!name || standardNames.has(name) || theoremNames.has(name) || declared.has(name)) return null;
  if (!functions.has(name) && name !== "enum" && name !== "list") return null;
  return scanContentCall(source, at);
}

/**
 * An unescaped `#[` whose balanced `]` is on a later line, followed only by
 * spaces. Returns the offsets of the opening `#`, the end after `]`, and the
 * body's range, or null.
 */
export function typstScope(source, at = 0) {
  if (!source.startsWith("#[", at) || escapedAt(source, at) || inNonCode(source, at)) return null;
  const end = markupGroupEnd(source, at + 1);
  if (end == null) return null;
  const body = coverTypstBareUrls(source.slice(at + 2, end - 1));
  if (!body.includes("\n") || unsafeScope.test(body) || nestedBodyUnsafe(body, true)) return null;
  let tail = end;
  while (source[tail] === " " || source[tail] === "\t") tail++;
  if (tail < source.length && source[tail] !== "\n" && source[tail] !== "\r") return null;
  return { from: at, end, bodyStart: at + 2, bodyEnd: end - 1 };
}

/** Container for a content call. `declared` holds proven wrappers; `functions` holds local `#let` names. */
export function parseTypstContentCall(source, { declared, functions, parseBlocks, parseInline, withOriginal }) {
  const call = typstContentCall(source, 0, declared, functions);
  if (!call) return null;
  const { contents } = call;
  const attrs = {
    environment: call.name, args: call.args, titleMode: "content-call", raw: source, format: "typst",
    bodyStart: contents[0].from, bodyEnd: contents.at(-1).to,
  };
  if (contents.length === 1) {
    const children = parseBlocks(source.slice(attrs.bodyStart, attrs.bodyEnd));
    return withOriginal({ type: "container", attrs, content: children.length ? children : [{ type: "paragraph", content: [] }] }, source, "typst");
  }
  // Each later group keeps its `][` separator as leading text, so the child raws partition the body.
  const content = contents.map(({ from, to }, index) => {
    const text = source.slice(from, to);
    const separator = index ? "][" : "";
    const lead = /^\s*/.exec(text)[0], trail = /\s*$/.exec(text)[0];
    const paragraph = {
      type: "paragraph", attrs: { leading: separator + lead, trailing: trail },
      content: parseInline(text.slice(lead.length, text.length - trail.length)),
    };
    return withOriginal(paragraph, separator + text, "typst");
  });
  return withOriginal({ type: "container", attrs, content }, source, "typst");
}

/** Container for a scope `#[ ... ]` that spans lines. */
export function parseTypstScope(source, { parseBlocks, withOriginal }) {
  const scope = typstScope(source, /^\s*/.exec(source)[0].length);
  if (!scope) return null;
  const children = parseBlocks(source.slice(scope.bodyStart, scope.bodyEnd));
  const attrs = { environment: "scope", titleMode: "content-call", raw: source, format: "typst", bodyStart: scope.bodyStart, bodyEnd: scope.bodyEnd };
  return withOriginal({ type: "container", attrs, content: children.length ? children : [{ type: "paragraph", content: [] }] }, source, "typst");
}

/** Shared bounded range extraction for protection and prose projection. */
function literalContextRange(source, at = 0) {
  const head = /^[ \t]*#(context|ellipse)[ \t]*\[/.exec(source.slice(at));
  if (!head) return null;
  const open = at + head[0].length - 1;
  const end = markupGroupEnd(source, open);
  if (end == null) return null;
  let from = open + 1;
  if (head[1] === "ellipse") {
    const setting = /^\s*#set[ \t]+align\(center\)[ \t]*(?:\r?\n)/.exec(source.slice(from));
    if (setting) from += setting[0].length;
  }
  const body = source.slice(from, end - 1);
  let scanned = body.replace(/\\./g, "xx");
  if (/```|\/\/|\/\*|#\{|#(?:set|show|let|for|while|if|import|include|context)\b/.test(scanned)) return null;
  const calls = scanUnknownInline(scanned, "typst", new Set());
  for (const call of calls.reverse()) {
    if (!/^#(?:here|target)\([\w \t.,:"'-]*\)(?:\.position\([\w \t.,:"'-]*\))?$/.test(call.value)) return null;
    scanned = scanned.slice(0, call.from) + scanned.slice(call.to);
  }
  if (scanned.includes("#")) return null;
  return { from, end, body };
}

/** Literal markup in context/ellipse; embedded programs remain native objects. */
export function parseTypstLiteralContext(source, { parseInline, withOriginal }) {
  const range = literalContextRange(source);
  if (!range || source.slice(range.end).trim()) return null;
  const { from, end, body } = range;
  const leading = (body.trim() ? /^\s*/ : /^[ \t]*/).exec(body)[0];
  const trailing = /\s*$/.exec(body.slice(leading.length))[0];
  const content = parseInline(body.slice(leading.length, body.length - trailing.length));
  return withOriginal({ type: "paragraph", attrs: {
    leading: source.slice(0, from) + leading,
    trailing: trailing + source.slice(end - 1),
  }, content }, source, "typst");
}

export function typstLiteralContextEnd(source, at) {
  return literalContextRange(source, at)?.end ?? null;
}
