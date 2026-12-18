import { encodeTypstProse, decodeTypstProse, typstFrontmatter } from "./typst-frontmatter.js";
import { encodeMetadataTitle, findMetadataTitle, metadataPrefix, replaceMetadataTitle } from "./metadata-title.js";
import { markdownMetadataFields, quartoMetadata, replaceQuartoMetadata } from "./quarto-metadata.js";
import { findLatexMetadataFields } from "./latex-metadata.js";
import { spellsText } from "./escaped-text.js";
import { minimalChange, escapeNativeText } from "../prosemirror-shared/native.js";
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


/** Whole-title fallback for styled content that cannot be edited as one literal range. */
export function replaceTitle({ source, format, value }) {
  if (typeof source !== "string" || typeof value !== "string" || !["markdown", "quarto"].includes(format)) return null;
  const info = metadataFieldsFor(source, format)("metadata_title");
  if (!info) return null;
  const next = replaceMetadataTitle(source, format, value, info.value);
  if (next == null) return null;
  if (next === source) return { from: info.from, to: info.from, expected: "", insert: "" };
  const change = minimalChange(source, next);
  return change.from < info.from || change.to > info.to ? null : change;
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

/** Replace one parser-owned literal run, using local visual UTF-16 offsets. */
export function replaceText({ source, format, field, from, to, oldText, text }) {
  if (typeof source !== "string" || source !== field?.source || !["latex", "typst", "markdown", "quarto"].includes(format) ||
      field.node?.type !== "paragraph" || !Array.isArray(field.runs) ||
      !Number.isInteger(field.from) || !Number.isInteger(field.to) || field.from < 0 || field.to < field.from || field.to > source.length ||
      !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from ||
      typeof oldText !== "string" || typeof text !== "string" || /[\r\n]/.test(text)) return null;
  /** @type {{value:string, visual:number, start:number, end:number, offsets?:Array<number|null>|null, marks?:any[]}|null} */
  let candidate = null;
  let matches = 0;
  for (const run of field.runs) {
    if (from >= run.visual && to <= run.visual + run.value.length) { candidate = run; matches++; }
  }
  if (!candidate || matches !== 1 || candidate.offsets ||
      ![candidate.visual, candidate.start, candidate.end].every(Number.isInteger) ||
      candidate.start < field.from || candidate.end > field.to || candidate.end - candidate.start !== candidate.value.length ||
      source.slice(candidate.start, candidate.end) !== candidate.value) return null;
  const a = from - candidate.visual, b = to - candidate.visual, marks = candidate.marks || [];
  if (!clusterEdge(candidate.value, a) || !clusterEdge(candidate.value, b) || candidate.value.slice(a, b) !== oldText ||
      !text && marks.length && oldText === candidate.value) return null;
  const value = candidate.value.slice(0, a) + text + candidate.value.slice(b);
  // These forms need structural/table context not supplied by this literal operation.
  if (format === "typst" && (/[/`~<>]/.test(text) || /(?:^|\n)[ \t]*(?:[+=-](?:[ \t]|$)|\d+\.[ \t])/.test(value))) return null;
  if ((format === "markdown" || format === "quarto") && /^(?: {4}|\t| {0,3}(?:[-+][ \t]|\d+[.)][ \t]|:{3}|~{3}))/.test(value)) return null;
  return replaceNativeText({ source, format, from: candidate.start + a, to: candidate.start + b, expected: oldText,
    text, marks, covered: marks });
}
