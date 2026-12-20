import { typstLinks } from "./inline-scanner.js";

// Native blocks retain their separators. PM-created blocks have none.
export function joinBlocks(renderBlock, nodes, fmt, newline = "\n") {
  let result = "";
  for (let i = 0; i < nodes.length; i++) {
    const part = renderBlock(nodes[i], fmt);
    if (i) {
      const prev = nodes[i - 1];
      // A wrapped Markdown list may follow prose without a blank line.
      // Keep its original boundary. New paragraphs need a blank line.
      const listStart = (fmt === "markdown" || fmt === "quarto") &&
        prev.attrs?.raw && /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(nodes[i].attrs?.raw ?? "");
      const footnoteDefinition = node => {
        if (!node.attrs?.raw || !node.attrs?.original) return false;
        const prefix = node.attrs.leading || node.attrs.raw;
        return /^[ \t]*\[\^[^\]\r\n]+\]:[ \t]*/.test(prefix);
      };
      const adjacentFootnotes = (fmt === "markdown" || fmt === "quarto") &&
        footnoteDefinition(prev) && footnoteDefinition(nodes[i]);
      const latexMetadataParagraph = node => node.type === "paragraph" &&
        /^\s*\\(?:title|author|date|keywords|address|affiliation|affil|institute|curraddr|email|ead|cortext|authornote|phone|homepage|IEEEauthorblockN|IEEEauthorblockA|cvitemwithcomment|cvlistitem)\b/.test(node.attrs.leading || "");
      const adjacentLatexMetadata = fmt === "latex" && prev.attrs?.raw != null && nodes[i].attrs?.raw != null &&
        (latexMetadataParagraph(prev) || latexMetadataParagraph(nodes[i]));
      const inlineMathBoundary = fmt === "typst" &&
        ((prev.type === "math_display" && prev.attrs?.inlineJoinAfter) ||
         (nodes[i].type === "math_display" && nodes[i].attrs?.inlineJoinBefore));
      // A scope opened on the same line as preceding prose has no newline between them.
      const sameLineScope = fmt === "typst" && nodes[i].type === "container" && nodes[i].attrs?.environment === "scope" &&
        /^#\[/.test(nodes[i].attrs.raw ?? "") && typeof prev.attrs?.raw === "string" && !/\n[ \t]*$/.test(prev.attrs.raw);
      const need = inlineMathBoundary || sameLineScope ? 0 : adjacentFootnotes || adjacentLatexMetadata ? 1 : !listStart && prev.type === "paragraph" && nodes[i].type === "paragraph" ? 2 : 1;
      const boundary = (result.match(/\s*$/)?.[0] || "") + (part.match(/^\s*/)?.[0] || "");
      result += newline.repeat(Math.max(0, need - (boundary.match(/\n/g)?.length || 0)));
    }
    result += part;
  }
  return result;
}

/**
 * Escape text for its place in native source. With `before`, the source in front of typed or pasted text,
 * Typst markers inside a bare link stay bare, because a backslash would end the link.
 */
export function escapeNativeText(value, format, before = null) {
  const escapes = format === "latex"
    ? { "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "%": "\\%", "#": "\\#", "&": "\\&", "_": "\\_", "$": "\\$", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" }
    : format === "typst"
      ? { "\\": "\\\\", "{": "\\{", "}": "\\}", "#": "\\#", "*": "\\*", "_": "\\_", "$": "\\$", "[": "\\[", "]": "\\]", "@": "\\@" }
      : { "\\": "\\\\", "`": "\\`", "*": "\\*", "_": "\\_", "{": "\\{", "}": "\\}", "[": "\\[", "]": "\\]", "<": "\\<", ">": "\\>", "#": "\\#", "|": "\\|" };
  if (format !== "typst" || before == null) return [...value].map(char => escapes[char] ?? char).join("");
  const line = before.slice(before.lastIndexOf("\n") + 1), links = typstLinks(line + value.replace(/[\\{}[\]]/g, " "));
  return value.replace(/[\\{}#*_$[\]@]/g, (char, at) => links.some(link => link.from < line.length + at && line.length + at < link.to) ? char : `\\${char}`);
}

/**
 * Escape a marker that would turn already escaped paragraph text into a list, a heading or another block.
 * Dashes before a word stay: `-- text` is an en dash. A Markdown line of three or more is a rule.
 * Spaces before a marker do not disarm it, but four of them start a Markdown code block.
 */
export function escapeParagraphStart(value, format) {
  if (format === "markdown" || format === "quarto") return value
    .replace(/^( {0,3})(?=[-+*:~](?:\s|$)|#{1,6}(?:\s|$)|>|:::|~~~|([-*_])(?:[ \t]*\2){2,}[ \t]*(?:\r?\n|$))/, "$1\\")
    .replace(/^( {0,3}\(?\d+)([.)])(?=\s|$)/, "$1\\$2");
  if (format === "typst") return value
    .replace(/^([ \t]*)(?=[-+/](?:\s|$)|\/\/|=+(?:\s|$))/, "$1\\")
    .replace(/^([ \t]*\d+)\.(?=\s|$)/, "$1\\.");
  return value;
}

/** The escape that prose at `at` needs to start a paragraph: replace source up to `to` with `insert`. */
export function paragraphStartEscape(source, at, format) {
  const line = /^.*/.exec(source.slice(at))[0];
  const escaped = escapeParagraphStart(line, format);
  if (escaped === line) return { to: at, insert: "" };
  let shared = 0;
  while (escaped[shared] === line[shared]) shared++;
  return { to: at + shared, insert: escaped.slice(0, shared + 1) };
}
