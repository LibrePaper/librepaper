import { encodeTypstProse, decodeTypstProse, typstFrontmatter } from "./typst-frontmatter.js";
import { encodeMetadataTitle, findMetadataTitle, metadataPrefix } from "./metadata-title.js";
import { markdownMetadataFields, quartoMetadata, replaceQuartoMetadata } from "./quarto-metadata.js";
import { findLatexMetadataFields } from "./latex-metadata.js";
import { spellsText } from "./escaped-text.js";
import { minimalChange, escapeNativeText } from "./native.js";
import { walkInline } from "./inline-walk.js";
import { wrapUncoveredText } from "./wrappers.js";

/** Resolve native metadata only when requested; offsets address the supplied source. */
export function metadataFieldsFor(source, format) {
  let prefix, title, fields;
  return (type, attrs = {}) => {
    prefix ??= metadataPrefix(source, format);
    if (type === "metadata_title") {
      if (title === undefined) title = findMetadataTitle(prefix, format) ||
        (prefix !== source ? findMetadataTitle(source, format) : null);
      return title;
    }
    if (type !== "metadata_field") return null;
    fields ??= format === "latex" ? findLatexMetadataFields(prefix)
      : format === "quarto" ? quartoMetadata(prefix)
      : format === "markdown" ? markdownMetadataFields(prefix) : typstFrontmatter(prefix);
    // Standalone comments can end the native Typst setup prefix even though
    // the literal wrapper remains discoverable in the complete native source.
    if (format === "typst" && !fields[attrs.fieldIndex] && prefix !== source) {
      fields = typstFrontmatter(source);
      prefix = source;
    }
    return fields[attrs.fieldIndex] ?? null;
  };
}

/** A PM-independent literal field edit. Bounds are exact owned native offsets. */
export function replaceField({ source, format, field, from, to, oldText, text, value }) {
  if (typeof source !== "string" || typeof oldText !== "string" || typeof text !== "string" ||
      !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > source.length) return null;
  const type = field?.type, attrs = field?.attrs || {};
  const info = metadataFieldsFor(source, format)(type, attrs);
  if (!info || from < info.from || to > info.to ||
      type === "metadata_field" && attrs.kind != null && attrs.kind !== info.kind) return null;
  const expected = source.slice(from, to);
  const bracket = format !== "typst" && attrs.kind === "abstract" || info.encoding === "prose";
  const quoted = format === "typst" && (type === "metadata_title" ? info.kind !== "typst-content" : !bracket);
  const prose = format === "typst" && !quoted;
  // Nested YAML values are replaced as a whole using the fresh native descriptor.
  if (quoted ? expected !== encodeMetadataTitle(oldText, { kind: format })
    : prose ? decodeTypstProse(expected, 0)?.value !== oldText
    : !spellsText(expected, oldText, format, source.slice(0, from)) && !(format === "quarto" && type === "metadata_field" && "nested" in info)) return null;
  let insert;
  if (type === "metadata_title") insert = encodeMetadataTitle(text, info);
  else if (format === "quarto" || format === "markdown") {
    if (typeof value !== "string") return null;
    const next = replaceQuartoMetadata(source, info, value);
    return next == null ? null : minimalChange(source, next);
  } else if (bracket) {
    if (format !== "typst" && /[\[\]#\r\n]/.test(text)) return null;
    insert = format === "typst" ? encodeTypstProse(text) : text;
  } else insert = encodeMetadataTitle(text, { kind: format });
  return insert == null ? null : { from, to, expected, insert };
}


/** Execute an already-owned native range; editor adapters do not walk again. */
export function replaceNativeText({ source, format, from, to, text, expected = null, marks = [], covered = [], prefix = "", removePrevious = 0 }) {
  if (typeof source !== "string" || typeof text !== "string" || !Number.isInteger(from) || !Number.isInteger(to) ||
      !Number.isInteger(removePrevious) || removePrevious < 0 || from < removePrevious || to < from || to > source.length) return null;
  if (expected != null && source.slice(from, to) !== expected) return null;
  const start = from - removePrevious;
  let insert = prefix + escapeNativeText(text, format, source.slice(0, start));
  if ((format === "markdown" || format === "quarto") && marks.some(mark =>
    mark.attrs?.sourceOpen === "~" || mark.attrs?.sourceOpen === "^")) insert = insert.replaceAll(" ", "\\ ");
  insert = wrapUncoveredText(insert, marks, covered, format);
  return { from: start, to, expected: source.slice(start, to), insert };
}

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const clusterEdge = (text, offset) => {
  if (offset === 0 || offset === text.length) return true;
  if (!/[^\x20-\x7e]/.test(text)) return true;
  if (!segmenter) return false;
  for (const part of segmenter.segment(text)) if (part.index === offset) return true;
  return false;
};

/** Replace a single literal run in a parsed JSON paragraph, using local visual offsets. */
export function replaceText({ source, format, field, from, to, oldText, text }) {
  const node = field?.node, content = node?.content || [];
  if (typeof source !== "string" || !["latex", "typst", "markdown", "quarto"].includes(format) ||
      node?.type !== "paragraph" || !Number.isInteger(field.from) || !Number.isInteger(field.to) ||
      field.from < 0 || field.to < field.from || field.to > source.length || !Number.isInteger(from) || !Number.isInteger(to) ||
      from < 0 || to < from || typeof oldText !== "string" || typeof text !== "string" || /[\r\n]/.test(text)) return null;
  let candidate = /** @type {{from:number,to:number,marks:any[],original:string,value:string}|null} */ (null), matches = 0, childIndex = 0;
  const ok = walkInline(content, source, field.from, field.to, format, {
    hidden() {},
    atom() { childIndex++; },
    text(value, visual, start, end, offsets) {
      const marks = content[childIndex++].marks || [];
      if (from < visual || to > visual + value.length) return;
      if (matches++) return;
      const a = from - visual, b = to - visual;
      if (offsets || !clusterEdge(value, a) || !clusterEdge(value, b) || value.slice(a, b) !== oldText) return;
      candidate = { from: start + a, to: start + b, marks, original: value, value: value.slice(0, a) + text + value.slice(b) };
    },
  });
  if (!ok || !candidate || matches !== 1 || !text && candidate.marks.length && oldText === candidate.original) return null;
  // These forms need structural/table context not supplied by this literal operation.
  if (format === "typst" && (/[/`~<>]/.test(text) || /(?:^|\n)[ \t]*(?:[+=-](?:[ \t]|$)|\d+\.[ \t])/.test(candidate.value))) return null;
  if ((format === "markdown" || format === "quarto") && /^(?: {4}|\t| {0,3}(?:[-+][ \t]|\d+[.)][ \t]|:{3}|~{3}))/.test(candidate.value)) return null;
  return replaceNativeText({ source, format, from: candidate.from, to: candidate.to, expected: oldText,
    text, marks: candidate.marks, covered: candidate.marks });
}
