import { q2TitleEdit } from "./q2-title.js";
import { simpleOrgEdit } from "../prosemirror-v2/org-edit.js";
import { orgLabelEdit } from "./org-objects.js";
import { parseDocument } from "../prosemirror-v2/parse.js";
import { planEdit } from "../prosemirror-v2/model.js";
import { escapeParagraphStart } from "../prosemirror-shared/native.js";
import { escapeInlineText } from "../prosemirror-shared/escapes.js";

// The edit owns only [from,to). Refuse a new block marker if disarming it
// would require rewriting a neighbouring character outside that interval.
export function encode(project, file, from, to, text, run) {
  if (/[\r\n\t\0]/.test(text) || !text.isWellFormed()) return null;
  if (run?.origin === "q2-title") return q2TitleEdit(project.texts[file], from, to, text, run);
  if (formatFor(project, file) === "org") return orgLiteral(project.texts[file], from, to, text);
  if (run?.inlineCode) {
    const ext = file.split(".").pop().toLowerCase();
    if (!/^(md|markdown|qmd|typ)$/.test(ext) || !/^[\p{L}\p{N}]*$/u.test(text)) return null;
    const source = project.texts[file];
    const lo = run.from, hi = run.to;
    if (typeof source !== "string" || source[lo - 1] !== "`" || source[hi] !== "`" ||
        source[lo - 2] === "`" || source[hi + 1] === "`") return null;
    const next = source.slice(lo, from) + text + source.slice(to, hi);
    return next && next === next.trim() ? text : null;
  }
  const format = formatFor(project, file);
  let encoded = literalText(text, format);
  if (encoded == null || format === "latex" || format === "html") return encoded;
  const source = project.texts[file];
  const left = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
  const right = /^[^\r\n]*/.exec(source.slice(to))[0];
  if (format === "quarto") {
    encoded = escapeQuartoReferences(left, encoded, right);
    if (encoded == null) return null;
  }
  const line = left + encoded + right;
  const escaped = escapeParagraphStart(line, format);
  if (line === escaped || escapeParagraphStart(left + source.slice(from, to) + right, format) !==
      left + source.slice(from, to) + right) return encoded;
  if (!escaped.startsWith(left) || !escaped.endsWith(right) || !encoded) return null;
  return escaped.slice(left.length, escaped.length - right.length);
}

// Scan from the last ampersand before the edit. A reference can cross
// either edge, and a deletion can join its opening and closing fragments.
function escapeQuartoReferences(left, insert, right) {
  const start = left.length;
  const end = start + insert.length;
  const scanFrom = left.lastIndexOf("&");
  if (scanFrom < 0 && !insert.includes("&")) return insert;
  const offset = scanFrom < 0 ? start : scanFrom;
  const line = left + insert + right;
  let escaped = "";
  let cursor = start;
  for (const match of line.slice(offset).matchAll(/&(?:[a-z][a-z0-9]*|#(?:\d+|x[0-9a-f]+));/gi)) {
    const amp = offset + match.index;
    const semi = amp + match[0].length - 1;
    if (amp >= end) break;
    if (semi < start) continue;
    let before = amp;
    while (line[before - 1] === "\\") before--;
    if ((amp - before) % 2) continue;
    const escapeAt = amp >= start ? amp : semi < end ? semi : null;
    if (escapeAt == null) return null;
    escaped += line.slice(cursor, escapeAt) + "\\";
    cursor = escapeAt;
  }
  return escaped + line.slice(cursor, end);
}

export function formatFor(project, file) {
  const ext = file.split(".").pop().toLowerCase();
  return ({ md: "markdown", markdown: "markdown", qmd: "quarto", tex: "latex", typ: "typst",
    org: "org", htm: "html", html: "html" })[ext] ?? project.format;
}

// Reuse the native Org delimiter guard for structural lines and punctuation.
// On ordinary prose the same simple-line invariant keeps typing local.
function orgLiteral(source, from, to, text) {
  if (simpleOrgEdit(source, from, to, text)) return text;
  const snapshot = parseDocument(source, "org", { caret: from });
  const field = snapshot.fields.find(f => f.from <= from && f.to >= to);
  if (!field) return orgLabelEdit(source, from, to, text);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: from - field.from,
    to: to - field.from, text });
  if (plan?.changes.length !== 1) return null;
  const [edit] = plan.changes;
  return edit.from === from && edit.to === to && edit.insert === text ? text : null;
}

function literalText(text, format) {
  if (format === "org") return text;
  if (format === "html") return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  if (!["markdown", "quarto", "typst", "latex"].includes(format)) return null;
  const encoded = escapeInlineText(text, format);
  if (format === "latex") return encoded;
  return format === "typst" ? encoded.replace(/[<>~]/g, "\\$&") : encoded.replace(format === "quarto" ? /@/g : /[&@]/g, "\\$&");
}

// Verify the output against the same forward encoder. Paragraph guards
// can add one backslash to an otherwise literal punctuation character.
export function literalGaps(project, file, text, insert) {
  const format = formatFor(project, file);
  const guarded = format === "typst" || format === "markdown" || format === "quarto";
  const gaps = [];
  let source = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === insert[source] && !/[\\&]/.test(text[at])) {
      source++;
      continue;
    }
    const char = text[at];
    let encoded = literalText(char, format);
    if (format === "quarto" && insert[source] === "\\" && /[&;]/.test(char)) encoded = "\\" + char;
    if (guarded && encoded === char && insert[source] === "\\" && /[-+*=.:~/)]/.test(char)) encoded = "\\" + char;
    if (encoded == null || !insert.startsWith(encoded, source)) return null;
    if (encoded !== char) gaps.push({ at, source, length: encoded.length });
    source += encoded.length;
  }
  return source === insert.length ? gaps : null;
}
