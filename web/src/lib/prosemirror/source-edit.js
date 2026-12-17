import { encodeTypstProse, decodeTypstProse, typstFrontmatter } from "./typst-frontmatter.js";
import { encodeMetadataTitle, findMetadataTitle, metadataPrefix } from "./metadata-title.js";
import { markdownMetadataFields, quartoMetadata, replaceQuartoMetadata } from "./quarto-metadata.js";
import { findLatexMetadataFields } from "./latex-metadata.js";
import { spellsText } from "./escaped-text.js";
import { minimalChange } from "./native.js";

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
