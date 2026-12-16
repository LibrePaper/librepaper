import { latexMetadataCommands } from "./metadata-title.js";
import { balancedGroupEnd } from "./inline-scanner.js";

/** Literal, top-level names in a LaTeX \author field; decorations remain raw. */
export function findLatexMetadataAuthors(prefix) {
  const source = String(prefix ?? ""), matches = latexMetadataCommands(source, "author");
  const result = [];
  for (const match of matches) {
    const fieldFrom = match.index;
    const open = fieldFrom + match[0].length;
    if (source[open] !== "{") return [];
    const fieldEnd = balancedGroupEnd(source, open, "{", "}");
    if (fieldEnd == null) return [];
    const bodyFrom = open + 1, bodyTo = fieldEnd - 1;
    const parts = [];
    let depth = 0, start = bodyFrom, at = bodyFrom;
    while (at < bodyTo) {
      if (source[at] === "\\") {
        const command = /^\\([A-Za-z@]+)/.exec(source.slice(at));
        if (command && command[1] === "and" && depth === 0) {
          parts.push([start, at]); start = at + command[0].length; at = start; continue;
        }
        at += command?.[0].length ?? 2; continue;
      }
      if (source[at] === "{") depth++;
      else if (source[at] === "}") depth--;
      at++;
    }
    parts.push([start, bodyTo]);
    for (const [partFrom, partTo] of parts) {
      const decoration = /\\(?:thanks|affiliation|inst)\s*\{/.exec(source.slice(partFrom, partTo));
      const nameTo = decoration ? partFrom + decoration.index : partTo;
      const value = source.slice(partFrom, nameTo).trimStart();
      const from = partFrom + source.slice(partFrom, nameTo).search(/\S|$/);
      if (!value || /[{}\\%$]/.test(value)) return [];
      result.push({ kind: "author", value, from, to: from + value.length, fieldFrom: partFrom, fieldTo: partTo });
    }
  }
  return result;
}

/** Literal class metadata fields whose visible values are ordinary text. */
export function findLatexClassFields(prefix) {
  const source = String(prefix ?? ""), result = [], topCommands = [];
  const commands = new Set(["phone", "email", "homepage", "address", "affiliation", "institute", "keywords", "curraddr"]);
  for (const name of commands) {
    if (!source.includes("\\" + name)) continue;
    for (const match of latexMetadataCommands(source, name)) topCommands.push({ ...match, 1: name });
  }
  for (const match of topCommands) {
    let at = match.index + match[0].length;
    if (source[at] === "[") { const optionEnd = balancedGroupEnd(source, at, "[", "]"); if (optionEnd == null) continue; at = optionEnd; }
    while (/[ \t]/.test(source[at] || "")) at++;
    let arg = 0;
    while (source[at] === "{") {
      const end = balancedGroupEnd(source, at, "{", "}");
      if (end == null) break;
      const valueFrom = at + 1, valueTo = end - 1, raw = source.slice(valueFrom, valueTo);
      // Address has multiple structured fields; emit each proven literal argument.
      if (match[1] === "address" || match[1] === "institute") {
        const separators = match[1] === "address" ? /\\\\/g : /\\and\b/g;
        let cursor = 0;
        for (const sep of raw.matchAll(separators)) {
          const segment = raw.slice(cursor, sep.index), value = segment.trim();
          const leading = segment.length - segment.trimStart().length;
          if (!/[\\{}%$]/.test(value)) result.push({ kind: match[1], value, from: valueFrom + cursor + leading,
            to: valueFrom + cursor + leading + value.length, fieldFrom: valueFrom + cursor, fieldTo: valueFrom + sep.index, command: match[1], argument: arg });
          cursor = sep.index + sep[0].length;
        }
        const segment = raw.slice(cursor), value = segment.trim(), leading = segment.length - segment.trimStart().length;
        if (!/[\\{}%$]/.test(value)) result.push({ kind: match[1], value, from: valueFrom + cursor + leading,
          to: valueFrom + cursor + leading + value.length, fieldFrom: valueFrom + cursor, fieldTo: valueTo, command: match[1], argument: arg });
      } else if (!/[\\{}%$]/.test(raw)) {
        const leading = raw.length - raw.trimStart().length;
        const value = raw.trim();
        result.push({ kind: match[1], value, from: valueFrom + leading, to: valueFrom + leading + value.length,
          fieldFrom: valueFrom, fieldTo: valueTo, command: match[1], argument: arg });
      }
      at = end; arg++;
      if (match[1] !== "address") break;
      while (/[ \t]/.test(source[at] || "")) at++;
    }
  }
  return result;
}

export function findLatexMetadataFields(prefix) {
  const all = [...findLatexMetadataAuthors(prefix), ...findLatexClassFields(prefix)];
  return all.sort((a, b) => a.from - b.from);
}

export function replaceLatexMetadataField(prefix, index, value) {
  const field = findLatexMetadataFields(prefix)[index];
  if (!field || /[{}\\%$\r\n]/.test(value)) return null;
  return prefix.slice(0, field.from) + value + prefix.slice(field.to);
}

export function replaceMetadataAuthor(prefix, index, value) {
  const authors = findLatexMetadataAuthors(prefix), author = authors[index];
  if (!author || !String(value).trim() || /[{}\\%$\r\n]/.test(value)) return null;
  return prefix.slice(0, author.from) + value + prefix.slice(author.to);
}
