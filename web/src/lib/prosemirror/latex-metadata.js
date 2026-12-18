import { findLatexMetadataAuthors, findLatexClassFields } from "./latex-authors.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { latexMetadataCommands } from "./metadata-title.js";

const commandSet = new Set([
  "title", "author", "date", "keywords", "address", "affiliation", "institute", "curraddr", "email",
  "IEEEauthorblockN", "IEEEauthorblockA", "institution", "city", "country", "affil", "ead", "cortext", "authornote", "titlerunning", "authorrunning",
  "subject", "dedication", "dedicatory", "subjclass", "setkomavar",
]);

function argument(source, at, optional = false) {
  if (source[at] === "[") {
    if (!optional) return null;
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null) return null;
    at = end;
    while (/[ \t]/.test(source[at] || "")) at++;
  }
  if (source[at] !== "{") return null;
  const end = balancedGroupEnd(source, at, "{", "}");
  return end == null ? null : { open: at, end, valueFrom: at + 1, valueTo: end - 1 };
}

function literalField(source, from, to, kind) {
  const raw = source.slice(from, to);
  const leading = raw.length - raw.trimStart().length;
  const value = raw.trim();
  if (!value || /[{}%$]/.test(value) || /\\(?!\\|and\b|inst\s*\{\d+\})/.test(value)) return null;
  return { kind, value, from: from + leading, to: from + leading + value.length, fieldFrom: from, fieldTo: to };
}

function nestedFields(source, outerName, innerNames, kind) {
  const fields = [];
  for (const outer of latexMetadataCommands(source, outerName)) {
    const outerOpen = outer.index + outer[0].length;
    const outerArg = argument(source, outerOpen, outerName === "author");
    if (!outerArg) continue;
    const body = source.slice(outerArg.valueFrom, outerArg.valueTo);
    for (const name of innerNames) {
      const pattern = new RegExp(`\\\\${name}(?![A-Za-z@])[ \\t]*\\{`, "g");
      for (const match of body.matchAll(pattern)) {
        const open = outerArg.valueFrom + match.index + match[0].lastIndexOf("{");
        const end = balancedGroupEnd(source, open, "{", "}");
        if (end == null || end > outerArg.valueTo) continue;
        const valueFrom = open + 1, valueTo = end - 1;
        const raw = source.slice(valueFrom, valueTo);
        // IEEE affiliations may contain native line breaks; each literal line is its own field.
        if (name === "IEEEauthorblockA") {
          let cursor = 0;
          for (const br of raw.matchAll(/\\\\\*?(?:\[[^\]]+\])?[ \t]*(?:\r?\n)?/g)) {
            const field = literalField(source, valueFrom + cursor, valueFrom + br.index, kind);
            if (field) fields.push(field);
            cursor = br.index + br[0].length;
          }
          const field = literalField(source, valueFrom + cursor, valueTo, kind);
          if (field) fields.push(field);
        } else {
          const field = literalField(source, valueFrom, valueTo, kind);
          if (field) fields.push(field);
        }
      }
    }
  }
  return fields;
}

/** Find directly editable literal metadata fields in the LaTeX prefix. */
export function findLatexMetadataFields(prefix) {
  const source = String(prefix ?? "");
  const fields = [...findLatexMetadataAuthors(source), ...findLatexClassFields(source)];
  for (const [name, kind] of [["titlerunning", "running-title"], ["authorrunning", "running-author"], ["subject", "subject"], ["dedication", "dedication"], ["dedicatory", "dedicatory"], ["subjclass", "subjclass"]]) {
    for (const match of latexMetadataCommands(source, name)) {
      const parsed = argument(source, match.index + match[0].length, name === "subjclass");
      if (!parsed) continue;
      const field = literalField(source, parsed.valueFrom, parsed.valueTo, kind);
      if (field) fields.push(field);
    }
  }
  for (const match of latexMetadataCommands(source, "setkomavar")) {
    const key = argument(source, match.index + match[0].length);
    if (!key || source.slice(key.valueFrom, key.valueTo).trim() !== "subject") continue;
    const value = argument(source, key.end, true);
    if (!value) continue;
    const field = literalField(source, value.valueFrom, value.valueTo, "subject");
    if (field) fields.push(field);
  }
  for (const match of latexMetadataCommands(source, "date")) {
    const parsed = argument(source, match.index + match[0].length);
    if (!parsed) continue;
    const raw = source.slice(parsed.valueFrom, parsed.valueTo);
    if (raw.trim() && !/[\\{}%$]/.test(raw)) {
      const lead = raw.length - raw.trimStart().length;
      const tail = raw.length - raw.trimEnd().length;
      fields.push({ kind: "date", value: raw.trim(), from: parsed.valueFrom + lead, to: parsed.valueTo - tail,
        fieldFrom: parsed.valueFrom, fieldTo: parsed.valueTo });
    }
  }
  // Only top-level literal preamble abstracts, excluding command definitions.
  for (const match of latexMetadataCommands(source, "begin")) {
    const at = match.index + match[0].length;
    if (!source.startsWith("{abstract}", at)) continue;
    const from = at + "{abstract}".length;
    const to = source.indexOf("\\end{abstract}", from);
    if (to < 0 || /[\\{}%$]/.test(source.slice(from, to))) continue;
    const field = literalField(source, from, to, "abstract");
    if (field) fields.push(field);
  }
  fields.push(...nestedFields(source, "author", ["IEEEauthorblockN"], "author"));
  fields.push(...nestedFields(source, "author", ["IEEEauthorblockA"], "affiliation"));
  fields.push(...nestedFields(source, "affiliation", ["institution"], "affiliation"));
  fields.push(...nestedFields(source, "affiliation", ["city", "country"], "affiliation"));
  const unique = new Map();
  for (const field of fields) unique.set(`${field.from}:${field.to}`, field);
  return [...unique.values()].sort((a, b) => a.from - b.from);
}

export function replaceLatexMetadataField(prefix, index, value) {
  const source = String(prefix ?? ""), field = findLatexMetadataFields(source)[index];
  if (!field || /[{}\\%$\r\n]/.test(value)) return null;
  return source.slice(0, field.from) + value + source.slice(field.to);
}

/** Parse a bounded standalone LaTeX title, author, date or affiliation command. */
export function parseLatexMetadataCommand(source, parseInline) {
  const leading = /^\s*/.exec(source)?.[0].length || 0;
  const head = /^\\([A-Za-z@]+)(?![A-Za-z@])[ \t]*/.exec(source.slice(leading));
  if (!head || !commandSet.has(head[1])) return null;
  const optional = ["author", "address", "affil", "cortext", "subjclass"].includes(head[1]);
  if (head[1] === "setkomavar") {
    const key = argument(source, leading + head[0].length);
    if (!key || source.slice(key.valueFrom, key.valueTo).trim() !== "subject") return null;
    const parsedValue = argument(source, key.end, true);
    if (!parsedValue || source.slice(parsedValue.end).trim()) return null;
    const body = source.slice(parsedValue.valueFrom, parsedValue.valueTo);
    if (/[\\{}%$]/.test(body)) return null;
    return {
      type: "paragraph",
      attrs: { raw: source, format: "latex", leading: source.slice(0, parsedValue.valueFrom), trailing: source.slice(parsedValue.valueTo) },
      content: parseInline(body),
    };
  }
  const parsed = argument(source, leading + head[0].length, optional);
  if (!parsed || source.slice(parsed.end).trim()) return null;
  const body = source.slice(parsed.valueFrom, parsed.valueTo);
  const allowedCommands = /\\(?:\\|and\b|inst\s*\{\d+\}|IEEEauthorblock[NA]\b|institution\b|city\b|country\b|sep\b)/g;
  // Elsevier note references are native inline objects inside literal fields.
  const noteReferences = /\\(?:tnoteref|fnref|corref)\s*\{[^{}\\%\r\n]+\}/g;
  const residue = body.replace(noteReferences, "").replace(allowedCommands, "");
  if (/\\|[{}%$]/.test(residue)) return null;
  return {
    type: "paragraph",
    attrs: { raw: source, format: "latex", leading: source.slice(0, parsed.valueFrom), trailing: source.slice(parsed.valueTo) },
    content: parseInline(body),
  };
}
