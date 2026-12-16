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
      const thanks = source.indexOf("\\thanks", partFrom);
      const nameTo = thanks >= 0 && thanks < partTo ? thanks : partTo;
      const value = source.slice(partFrom, nameTo).trimStart();
      const from = partFrom + source.slice(partFrom, nameTo).search(/\S|$/);
      if (!value || /[{}\\%$]/.test(value)) return [];
      result.push({ kind: "author", value, from, to: from + value.length, fieldFrom: partFrom, fieldTo: partTo });
    }
  }
  return result;
}

export function replaceMetadataAuthor(prefix, index, value) {
  const authors = findLatexMetadataAuthors(prefix), author = authors[index];
  if (!author || !String(value).trim() || /[{}\\%$\r\n]/.test(value)) return null;
  return prefix.slice(0, author.from) + value + prefix.slice(author.to);
}
