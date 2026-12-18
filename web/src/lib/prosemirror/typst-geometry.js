import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

const CALLS = new Set(["page", "pad", "rect", "square", "circle"]);
const LENGTH = /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px|%)$/;

function safeArguments(name, args) {
  if (["square", "circle"].includes(name)) return args == null;
  if (typeof args !== "string" || !args.trim()) return false;
  const allowed = name === "page" ? new Set(["margin", "flipped"])
    : name === "pad" ? new Set(["x", "y"])
      : new Set(["inset", "outset", "stroke"]);
  const fields = args.split(",").map(field => /^\s*([A-Za-z][\w-]*)\s*:\s*([^,]+)\s*$/.exec(field));
  if (!fields.length || fields.some(field => !field || !allowed.has(field[1]) || !(name === "page" && field[1] === "flipped" ? /^(?:true|false)$/.test(field[2].trim()) : LENGTH.test(field[2].trim())))) return false;
  return new Set(fields.map(field => field[1])).size === fields.length;
}

/** Parse a standalone Typst page/pad/shape wrapper with only literal dimensions. */
export function parseTypstGeometry(source, parseBlocks, withOriginal) {
  if (typeof source !== "string") return null;
  const leading = /^\s*/.exec(source)[0];
  const start = leading.length;
  const head = /^#([A-Za-z_][\w-]*)\b/.exec(source.slice(start));
  if (!head || !CALLS.has(head[1])) return null;
  const name = head[1];
  let cursor = start + head[0].length, args = null;
  if (source[cursor] === "(") {
    const end = balancedGroupEnd(source, cursor, "(", ")");
    if (end == null) return null;
    args = source.slice(cursor + 1, end - 1);
    cursor = end;
  }
  if (!safeArguments(name, args)) return null;
  while (/[ \t\r\n]/.test(source[cursor] || "")) cursor++;
  if (source[cursor] !== "[") return null;
  const end = balancedGroupEnd(source, cursor, "[", "]");
  if (end == null || source.slice(end).trim()) return null;
  const bodyStart = cursor + 1;
  const bodyEnd = end - 1;
  const content = parseBlocks(source.slice(bodyStart, bodyEnd));
  return withOriginal({
    type: "container",
    attrs: {
      environment: `typst-geometry-${name}`,
      args: args ?? "",
      titleMode: "content-call",
      raw: source,
      format: "typst",
      bodyStart,
      bodyEnd,
    },
    content,
  }, source, "typst");
}
