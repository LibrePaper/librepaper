import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { scanStyleInline } from "./styles.js";

// A `#rect` is editable only when it is a whole line whose arguments are plain
// literals and whose body is one line of prose with at most one `#text` wrapper.
const colorNames = ["black", "gray", "silver", "white", "navy", "blue", "aqua", "teal", "eastern", "purple", "fuchsia", "maroon", "red", "orange", "yellow", "olive", "green", "lime"];
const rectArgs = new Set(["fill", "stroke", "width", "height", "inset", "outset", "radius"]);
const textArgs = new Set(["fill", "size", "weight", "style", "font", "tracking", "kerning", "lang"]);
const literalTerm = new RegExp(`^(?:${colorNames.join("|")}|auto|none|0|(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:pt|pc|in|cm|mm|em|rem|px|%)|rgb\\(\\s*"#[\\da-f]{3,8}"\\s*\\)|luma\\(\\s*\\d+(?:\\.\\d+)?%?\\s*\\))$`, "i");

// Split at a separator that sits outside quotes and brackets.
function topLevelParts(text, separator) {
  const parts = [];
  let depth = 0, quote = false, start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") { i++; continue; }
    if (char === "\"") { quote = !quote; continue; }
    if (quote) continue;
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
    else if (char === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

function literalArgs(args) {
  if (/[\r\n]/.test(args)) return false;
  if (!args.trim()) return true;
  return topLevelParts(args, ",").every(part => {
    const named = /^\s*([a-z]+)\s*:\s*([\s\S]*?)\s*$/.exec(part);
    if (!named || !rectArgs.has(named[1])) return false;
    return topLevelParts(named[2], "+").every(term => literalTerm.test(term.trim()));
  });
}

function literalBody(body) {
  // Outer content-block whitespace is formatting. Within prose, accept a
  // native Typst hard break only when its backslash directly ends a line.
  const content = body.trim();
  const prose = content.replace(/\\[ \t]*\r?\n[ \t]*/g, " ");
  if (/[\r\n`$\\]/.test(prose) || prose.includes("//") || prose.includes("/*")) return false;
  if (!/[\p{L}\p{N}]/u.test(prose)) return false;
  const hashes = [...body.matchAll(/#/g)];
  if (!hashes.length) return true;
  if (hashes.length > 1) return false;
  const at = hashes[0].index;
  const span = scanStyleInline(body, "typst").find(item => item.type === "text_style" && item.from === at);
  if (!span || !("args" in span)) return false;
  if (/[\\#$@*_`[\]{}<>~\r\n]/.test(body.slice(span.contentFrom, span.contentTo)) || body.slice(span.contentFrom, span.contentTo).includes("//")) return false;
  return topLevelParts(span.args, ",").every(part => !part.trim() || textArgs.has(/^\s*([a-z]+)\s*:/.exec(part)?.[1]));
}

/** Return the native argument text and body offsets of a literal `#rect` line, or null. */
export function typstLiteralRect(source) {
  const head = /^\s*#rect(?![\w-])/.exec(source);
  if (!head) return null;
  let at = head[0].length, args = "";
  if (source[at] === "(") {
    const end = balancedGroupEnd(source, at, "(", ")");
    if (end == null) return null;
    args = source.slice(at + 1, end - 1);
    if (!literalArgs(args)) return null;
    at = end;
  }
  if (source[at] !== "[") return null;
  const end = balancedGroupEnd(source, at, "[", "]");
  if (end == null || source.slice(end).trim()) return null;
  const bodyStart = at + 1, bodyEnd = end - 1;
  if (!literalBody(source.slice(bodyStart, bodyEnd))) return null;
  return { args, bodyStart, bodyEnd };
}

/** Parse a literal `#rect` as a container whose children are the body prose. */
export function parseTypstRect(source, parseBlocks) {
  const rect = typstLiteralRect(source);
  if (!rect) return null;
  const content = parseBlocks(source.slice(rect.bodyStart, rect.bodyEnd));
  return {
    type: "container",
    attrs: { environment: "rect", args: rect.args, raw: source, format: "typst", bodyStart: rect.bodyStart, bodyEnd: rect.bodyEnd },
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
}
