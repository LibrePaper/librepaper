import { splitTypstArgs } from "./tables.js";
import { balancedGroupEnd } from "./inline-scanner.js";
import { coverTypstBareUrls } from "./typst-inline-objects.js";

// A literal `#figure(table(...), caption: [...]) <label>` becomes a container
// with two children: the table, then a caption paragraph whose raw starts where
// the table ends. Any other argument shape returns null and stays raw.

const trimRange = (source, from, to) => {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  while (end > start && /\s/.test(source[end - 1])) end--;
  return { from: start, to: end };
};

/**
 * @param {string} source Native chunk, including boundary whitespace.
 * @param {{parseTable: (raw: string, format: string, options: object) => object | null, parseInline: (value: string) => any[]}} helpers
 *   Table and inline parsers, passed in so this module does not import core.js.
 */
export function parseTypstTableFigure(source, { parseTable, parseInline }) {
  const head = /^\s*#figure\(/.exec(source);
  if (!head) return null;
  const close = balancedGroupEnd(source, head[0].length - 1, "(", ")");
  if (close == null) return null;
  const tail = /^[ \t]*(?:<([^<>\s]+)>)?\s*$/.exec(source.slice(close));
  if (!tail) return null;
  // Comments are not scanned, so a comment could hide a comma or a paren: decline.
  if (/\/\/|\/\*/.test(coverTypstBareUrls(source).slice(head[0].length, close))) return null;
  const args = splitTypstArgs(source, head[0].length, close - 1);
  if (!args?.length) return null;
  const parts = args.map(arg => trimRange(source, arg.from, arg.to));
  if (parts.some(part => part.from === part.to)) return null;

  // The first argument must be exactly one positional table(...) call.
  const tableStart = parts[0].from;
  const call = /^table\s*\(/.exec(source.slice(tableStart, parts[0].to));
  if (!call) return null;
  const callEnd = balancedGroupEnd(source, tableStart + call[0].length - 1, "(", ")");
  if (callEnd == null || callEnd > parts[0].to) return null;
  // The positional table argument can continue with bracket cells after `table(...)`.
  // Let the table parser validate that suffix and partition it from the caption.
  const tableEnd = parts[0].to;
  const table = parseTable(source.slice(tableStart, tableEnd), "typst", { parseInline });
  if (!table) return null;

  // Exactly one caption, given as a whole bracket group; the other arguments must be named.
  let caption = null;
  for (const part of parts.slice(1)) {
    const text = source.slice(part.from, part.to);
    const opening = /^caption\s*:\s*\[/.exec(text);
    if (opening) {
      if (caption) return null;
      const open = part.from + opening[0].length - 1;
      const end = balancedGroupEnd(source, open, "[", "]");
      if (end !== part.to) return null;
      caption = { open, end, text: source.slice(open + 1, end - 1) };
      continue;
    }
    if (!/^[A-Za-z_][\w-]*\s*:/.test(text)) return null;
  }
  if (!caption || /\n[ \t\r]*\n/.test(caption.text)) return null;

  // The caption raw starts at the table's end, so the two children partition the body.
  const paragraph = {
    type: "paragraph",
    attrs: {
      raw: source.slice(tableEnd, caption.end),
      format: "typst",
      leading: source.slice(tableEnd, caption.open + 1),
      trailing: "]",
    },
    content: parseInline(caption.text) ?? [],
  };
  return {
    type: "container",
    attrs: { environment: "figure", raw: source, format: "typst", label: tail[1] || "", bodyStart: tableStart, bodyEnd: caption.end },
    content: [table, paragraph],
  };
}
