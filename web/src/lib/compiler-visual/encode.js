import { q2TitleEdit } from "./q2-title.js";
import { simpleOrgEdit } from "./source/org-edit.js";
import { orgLabelEdit } from "./org-objects.js";
import { parseDocument } from "./source/parse.js";
import { planEdit } from "./source/model.js";
import { escapeParagraphStart } from "../prosemirror-shared/native.js";
import { escapeInlineText } from "../prosemirror-shared/escapes.js";
import { keepsCitationKey, markdownInlineAt } from "./source/markdown-native.js";

// The edit owns only [from,to). Refuse a new block marker if disarming it
// would require rewriting a neighbouring character outside that interval.
export function encode(project, file, from, to, text, run) {
  // Newlines are structural, but tabs are valid literal input (notably when
  // pasting plain text).  Keep the latter local to the owned source span.
  if (/[\r\n\0]/.test(text) || !text.isWellFormed()) return null;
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
  if (encoded == null) return null;
  const source = sourceText(project, file);
  encoded = seamGuard(source, from, to, encoded, format);
  if (encoded == null || format === "latex" || format === "html") return encoded;
  const left = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
  const right = /^[^\r\n]*/.exec(source.slice(to))[0];
  if (format === "quarto") {
    encoded = escapeQuartoReferences(left, encoded, right);
    if (encoded == null) return null;
  }
  const line = left + encoded + right;
  const escaped = escapeParagraphStart(line, format);
  if (line !== escaped && escapeParagraphStart(left + source.slice(from, to) + right, format) ===
      left + source.slice(from, to) + right) {
    if (!escaped.startsWith(left) || !escaped.endsWith(right) || !encoded) return null;
    encoded = escaped.slice(left.length, escaped.length - right.length);
  }
  return format === "typst" || keepsCitation(source, from, to, encoded) ? encoded : null;
}

// Punctuation after a bare key is not part of it until a key character follows.
function keepsCitation(source, from, to, insert) {
  let end = from;
  while (/[.:]/.test(source[end - 1] ?? "")) end--;
  return keepsCitationKey(source, { from: end }, {
    changes: [{ from, to, insert }], source: source.slice(0, from) + insert + source.slice(to),
  });
}

function sourceText(project, file) {
  return typeof project.texts[file] === "string" ? project.texts[file] : "";
}

// Keep edits from changing the meaning of syntax immediately outside the
// owned run. These are the same local seams guarded by the native editor.
function seamGuard(source, from, to, insert, format) {
  const lineStart = source.lastIndexOf("\n", from - 1) + 1;
  const lineBefore = source.slice(lineStart, from);
  const tail = source.slice(to);
  const next = insert || tail;
  if (format === "latex" && /^[A-Za-z]/.test(next) &&
      /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/.test(lineBefore)) return insert ? "{}" + insert : null;
  // "-" continues a name, and so does "." before a letter (field access).
  if (format === "typst" && /^(?:[\p{L}\p{N}_-]|\.[\p{L}_])/u.test(next)) {
    const sigil = /(?<!\\)(?:#[\p{L}_][\p{L}\p{N}_.-]*|(?<![\p{L}\p{N}])@[\p{L}\p{N}_:.-]+)$/u.exec(lineBefore);
    // ";" after "#name." would be printed; the period is outside this edit.
    if (sigil && (!insert || (sigil[0][0] === "#" && sigil[0].endsWith(".")))) return null;
    if (sigil) return (sigil[0][0] === "#" ? ";" : "\\") + insert;
  }
  if (insert && format === "typst" && /^\(/.test(insert) && /(?<!\\)(?:\\\\)*#[A-Za-z_][\w.-]*(?:\[[^\]]*\])?$/.test(lineBefore)) return "\\(" + insert.slice(1);
  if ((format === "markdown" || format === "quarto") && /!$/.test(insert) && source[to] === "[" &&
      markdownInlineAt(source, to, source.length)?.bodyFrom != null) return insert.slice(0, -1) + "\\!";
  if (format === "latex" && /\\item[ \t]*$/.test(lineBefore) && /^\[/.test(insert)) return null;
  return insert;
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
  const literal = literalText(text, format);
  if (text === literal && format === "latex" && insert === "{}" + literal) return [{ at: 0, source: 0, length: 3 }];
  if (text === literal && format === "typst" && (insert === ";" + literal || insert === "\\" + literal))
    return [{ at: 0, source: 0, length: 2 }];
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
    if (guarded && encoded === char && insert[source] === "\\" && /[-+*=.:~/)!]/.test(char)) encoded = "\\" + char;
    if (encoded == null || !insert.startsWith(encoded, source)) return null;
    if (encoded !== char) gaps.push({ at, source, length: encoded.length });
    source += encoded.length;
  }
  return source === insert.length ? gaps : null;
}
