import { escapeAt } from "./escapes.js";

const prefixes = new Map([["mermaid", "%%|"], ["dot", "//|"], ["ojs", "//|"]]);
// One space after the prefix: a deeper key belongs to another option's value.
// Only escapes that captionEscape decodes are allowed; other values stay protected.
const captionOption = /^ (?:fig-cap|tbl-cap): +(?:"(?:[^"\\]|\\"|\\\\(?:\\\\|[!#-/:-@[\]-`{-~]))*"|'(?:[^'\\]|''|\\[^'])*') *$/;
const unsafe = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff]/;

/** Ranges inside the quotes of literal captions in one closed Quarto cell. */
export function cellCaptions(source, from, to) {
  const lines = source.slice(from, to).split("\n");
  const open = /^( {0,3})`{3,}[ \t]*\{([A-Za-z][\w-]*)(?:[\s,][^{}]*)?\}[ \t]*\r?$/.exec(lines[0]);
  if (!open) return [];
  const prefix = open[1] + (prefixes.get(open[2]) ?? "#|"), captions = [];
  let at = from + lines[0].length + 1;
  for (const raw of lines.slice(1)) {
    if (!raw.startsWith(prefix)) break;
    const line = raw.replace(/\r$/, ""), option = line.slice(prefix.length);
    if (captionOption.test(option) && !unsafe.test(option)) {
      const quote = line.trimEnd().at(-1);
      captions.push({ from: at + line.indexOf(quote) + 1, to: at + line.trimEnd().length - 1, quote });
    }
    at += raw.length + 1;
  }
  return captions;
}

/** One escape inside a recognized caption: YAML quoting around Markdown escapes. */
export function captionEscape(source, at, quote) {
  if (quote === "'") return source.startsWith("''", at) ? { to: at + 2, value: "'" } : escapeAt(source, at, "quarto");
  if (source[at] !== "\\") return null;
  if (source[at + 1] === '"') return { to: at + 2, value: '"' };
  return source[at + 2] === "\\" ? { to: at + 4, value: "\\" } : { to: at + 3, value: source[at + 2] };
}

/** Add YAML quoting to an edit that already carries its Markdown escapes. */
export function encodeCaptionEdit(quote, encoded) {
  if (unsafe.test(encoded.insert)) return null;
  const insert = quote === "'" ? encoded.insert.replaceAll("'", "''") : encoded.insert.replace(/[\\"]/g, "\\$&");
  return { ...encoded, insert, caret: encoded.from + insert.length };
}
