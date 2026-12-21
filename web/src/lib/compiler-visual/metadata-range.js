import { parse } from "parse5";

/**
 * Return the source span occupied by document metadata which is rendered
 * outside the prose projection.  This deliberately only recognizes metadata
 * whose boundaries can be established without guessing from rendered text.
 *
 * @param {string} format
 * @param {string} source
 * @returns {{ from: number, to: number } | null}
 */
export function metadataRange(format, source) {
  if (typeof source !== "string") return null;
  if (format === "html") return htmlMetadataRange(source);
  if (format === "org") return orgMetadataRange(source);
  return null;
}

function htmlMetadataRange(source) {
  let document;
  try {
    document = parse(source, { sourceCodeLocationInfo: true });
  } catch {
    return null;
  }
  const html = document.childNodes?.find(node => "tagName" in node && node.tagName === "html");
  if (!html || !("tagName" in html)) return null;
  const head = html.childNodes.find(node => "tagName" in node && node.tagName === "head");
  if (!head || !("tagName" in head)) return null;
  const location = head.sourceCodeLocation;
  // parse5 creates an implied head for fragments and for documents without an
  // explicit head.  Such a node has no tag locations and must not authorize a
  // source edit (the body is intentionally preserved verbatim).
  if (!location?.startTag || !location.endTag) return null;
  return { from: location.startTag.startOffset, to: location.endTag.endOffset };
}

// A conservative set of document-level Org setup keywords.  Affiliated
// keywords (NAME/CAPTION/ATTR_*) are intentionally excluded: once one appears
// at the top level the following element owns it, rather than the preamble.
const SETUP_KEYWORDS = new Set([
  "TITLE", "SUBTITLE", "AUTHOR", "EMAIL", "DATE", "LANGUAGE",
  "DESCRIPTION", "KEYWORDS", "SELECT_TAGS", "EXCLUDE_TAGS", "SETUPFILE",
  "OPTIONS", "PROPERTY", "COLUMNS", "TODO", "SEQ_TODO", "TYP_TODO",
  "STARTUP", "CATEGORY", "CONSTANTS", "MACRO", "BIBLIOGRAPHY",
  "BIBLIOGRAPHYSTYLE", "LATEX_HEADER", "LATEX_CLASS", "LATEX_CLASS_OPTIONS",
  "HTML_HEAD", "HTML_HEAD_EXTRA", "HTML_LINK_UP", "HTML_LINK_HOME",
  "CREATOR", "ARCHIVE", "FILETAGS", "EXPORT_FILE_NAME", "EXPORT_SELECT_TAGS",
  "EXPORT_EXCLUDE_TAGS",
]);

function orgMetadataRange(source) {
  let to = 0;
  for (const match of source.matchAll(/[^\r\n]+/g)) {
    const line = match[0].trimStart();
    if (!line || /^#(?:\s|$)/.test(line)) continue;
    const keyword = /^#\+(\w+):/.exec(line)?.[1].toUpperCase();
    if (!keyword || !SETUP_KEYWORDS.has(keyword)) break;
    to = match.index + match[0].length;
  }
  return to ? { from: 0, to } : null;
}
