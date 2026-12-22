import { TASK_LINE } from "../../tasks/grammar.js";
import { styleMark, scriptMark } from "../../prosemirror-shared/styles.js";
import { balancedGroupEnd } from "../../prosemirror-shared/inline-scanner.js";
import { markdownEntityAt } from "../../prosemirror-shared/markdown-inline-source.js";
import { latexEnvironment } from "../../prosemirror-shared/advanced.js";
import { captionEscape } from "./cells.js";

const lineAt = (source, at, limit) => {
  const next = source.indexOf("\n", at), to = next < 0 ? limit : Math.min(limit, next + 1);
  return { to, text: source.slice(at, to).replace(/\r?\n$/, "") };
};
/** End of a Markdown bracket group on one line; a quote inside it is plain text. */
export function bracketEnd(source, at, limit = lineAt(source, at, source.length).to) {
  const end = balancedGroupEnd(source.slice(at, limit).replaceAll('"', " "), 0, "[", "]");
  return end == null ? null : at + end;
}
const group = (source, at, limit, open, close) => {
  const end = open === "[" ? bracketEnd(source, at, limit) : balancedGroupEnd(source, at, open, close);
  return end != null && end <= limit ? end : null;
};
/** End of an attribute group such as `{.class key="value"}`, or null. Quoted values may hold braces. */
export function attributesEnd(source, at, limit) {
  if (source[at] !== "{") return null;
  const rest = source.slice(at, limit);
  if (!/^\{(?:[#.][\w-]|[A-Za-z][\w-]*\s*=)/.test(rest)) return null;
  const quoted = /^\{(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^"'{}])*\}/.exec(rest);
  return quoted ? at + quoted[0].length : group(source, at, limit, "{", "}");
}
// A label that Pandoc reads as a footnote mark or a citation before it looks for a span.
const reference = /^\^|(?:^|[^\\\p{L}\p{N}])@[\p{L}\p{N}_{]/u;
// Destination whitespace is allowed only before a properly delimited title.
function targetEnd(source, open, limit) {
  let at = open + 1;
  const space = () => { const from = at; while (at < limit && /[ \t\r\n]/.test(source[at])) at++; return at > from; };
  const leading = space();
  const titleOnly = leading && ["\"", "'", "("].includes(source[at]);
  if (titleOnly) { /* Empty destination with a separated title. */ }
  else if (source[at] === "<") {
    at++;
    while (at < limit && source[at] !== ">") {
      if (/[<\r\n]/.test(source[at])) return null;
      if (source[at] === "\\") at++;
      at++;
    }
    if (at >= limit) return null;
    at++;
  } else {
    let depth = 0;
    while (at < limit && !/\s/.test(source[at])) {
      const char = source[at];
      if (char === "\\") { if (at + 1 >= limit || /[\r\n]/.test(source[at + 1])) return null; at += 2; continue; }
      if (char === "(") depth++;
      else if (char === ")") { if (!depth) break; depth--; }
      else if (/[<>\x00-\x1f]/.test(char)) return null;
      at++;
    }
    if (depth) return null;
  }
  const separated = titleOnly || space();
  if (at < limit && source[at] === ")") return at + 1;
  if (!separated || !["\"", "'", "("].includes(source[at])) return null;
  const close = source[at] === "(" ? ")" : source[at];
  at++;
  while (at < limit && source[at] !== close) {
    if (source[at] === "\\") at++;
    else if (close === ")" && source[at] === "(" || /^\r?\n[ \t]*\r?\n/.test(source.slice(at, limit))) return null;
    at++;
  }
  if (at >= limit) return null;
  at++;
  space();
  return at < limit && source[at] === ")" ? at + 1 : null;
}

function imageOrLink(source, at, limit) {
  const image = source.startsWith("![", at), open = image ? at + 1 : at;
  if (source[open] !== "[") return null;
  const labelEnd = group(source, open, limit, "[", "]");
  if (labelEnd == null) return null;
  let end = labelEnd, generated = source.slice(open + 1, labelEnd - 1).includes("{{<");
  if (source[end] === "(") {
    const rawEnd = group(source, end, limit, "(", ")");
    generated ||= rawEnd != null && source.slice(end, rawEnd).includes("{{<");
    // Shortcode expansion can supply a destination: its spaces are native
    // program syntax, not proof that this is ordinary invalid-link prose.
    end = generated ? rawEnd : targetEnd(source, end, limit);
    // A literal opening keeps invalid link-looking prose out of the generic
    // bracket-object fallback without hiding its label or destination text.
    if (end == null) return { to: at + 1, image: false, value: source[at] };
  }
  else if (source[end] === "[") end = group(source, end, limit, "[", "]");
  else {
    const label = source.slice(open + 1, labelEnd - 1);
    end = image || !label || reference.test(label) ? null : attributesEnd(source, end, limit);
    return end == null ? null : { to: end, bodyFrom: open + 1, bodyTo: labelEnd - 1 }; // A bracketed span.
  }
  if (end == null) return null;
  if (source[end] === "{") end = group(source, end, limit, "{", "}");
  return end == null ? null : { to: end, image, generated, bodyFrom: open + 1, bodyTo: labelEnd - 1 };
}

// Prose is projected line by line; inline code and math may span a paragraph.
function paragraphLimit(source, at, limit, kind) {
  if ((kind === "prose" || kind === "item") && !lineAt(source, limit, source.length).text.trim()) limit = source.length;
  const stop = kind === "item" ? /\r?\n[ \t>]*(?:\r?(?:\n|$)|(?:[-+*]|\(?(?:\d+|[A-Za-z]|#)[.)])[ \t])/g : /\r?\n[ \t>]*\r?(?:\n|$)/g;
  stop.lastIndex = at + 1;
  return Math.min(limit, stop.exec(source)?.index ?? limit);
}
/** Quarto inline computations are protected native objects. */
export const quartoInlineExpression = body => /^\s*(?:\{[A-Za-z][\w.-]*\}|r(?=\s))/.test(body);

export function markdownCodeEnd(source, at, limit, kind) {
  const ticks = /^`+/.exec(source.slice(at, limit));
  if (!ticks) return null;
  limit = paragraphLimit(source, at, limit, kind);
  const close = /`+/g; close.lastIndex = at + ticks[0].length;
  for (let match; (match = close.exec(source)) && match.index < limit;) {
    if (match[0].length === ticks[0].length && close.lastIndex <= limit) return close.lastIndex;
  }
  return null;
}
/** End of the math that a dollar opens under Pandoc's rules, or null for text. `quote` is a cell caption's YAML quote. */
export function markdownMathEnd(source, at, limit, quote, kind) {
  limit = paragraphLimit(source, at, limit, kind);
  const display = source.startsWith("$$", at) ? source.indexOf("$$", at + 3) : -1;
  if (display >= 0 && display + 2 <= limit) return display + 2;
  if (/\s/.test(source[at + 1] || " ")) return null;
  for (let end = at + 1; end < limit; end++) {
    const escape = quote && captionEscape(source, end, quote);
    if (escape) end = escape.to - 1;
    else if (source[end] === "\\") end = (source.startsWith("\\text{", end) && group(source, end + 5, limit, "{", "}") || end + 2) - 1;
    else if (source[end + 1] === "$" && /\s/.test(source[end])) return null;
    else if (source[end] === "$" && end > at + 1) return /\d/.test(source[end + 1] || "") ? null : end + 1;
  }
  return null;
}

export const markdownWordBeforeAt = (source, at) => /[\p{L}\p{N}_@]$/u.test(source.slice(Math.max(0, at - 2), at));
const citationCharacter = /^[\p{L}\p{N}_:.+-]$/u;
/** A bare key owns internal dots/qualifiers, but not terminal punctuation. */
export function markdownCitationEnd(source, at, limit = source.length) {
  if (at + 1 >= limit || source[at] !== "@" || source[at - 1] === "\\" || markdownWordBeforeAt(source, at)) return null;
  const key = /^[\p{L}\p{N}_:.][\p{L}\p{N}_:.+-]*/u.exec(source.slice(at + 1, limit));
  if (!key) return null;
  let end = at + 1 + key[0].length;
  while (end > at + 1 && /[.:]/.test(source[end - 1])) end--;
  return end > at + 1 && end <= limit ? end : null;
}
/** Prose beside a bare citation may not extend or shorten its protected key. */
export function keepsCitationKey(source, field, plan) {
  let shift = 0;
  for (const change of plan.changes) {
    shift += change.insert.length - (change.to - change.from);
    if (source[change.to] !== "@") continue;
    const end = markdownCitationEnd(source, change.to);
    if (end == null) continue; // An email or already literal @ is not a citation.
    if (markdownCitationEnd(plan.source, change.to + shift) !== end + shift) return false;
  }
  let at = field.from;
  while (at > 0) {
    const low = source.charCodeAt(at - 1), start = Math.max(0, at - (low >= 0xdc00 && low <= 0xdfff ? 2 : 1));
    if (!citationCharacter.test(source.slice(start, at))) break;
    at = start;
  }
  at--;
  if (source[at] !== "@" || markdownCitationEnd(source, at, field.from) !== field.from) return true;
  return markdownCitationEnd(plan.source, at, plan.source.length) === field.from;
}

/** Native inline objects and literal labels; no document parser or editor types. */
export function markdownInlineAt(source, at, limit) {
  const rest = source.slice(at, limit);
  if (source[at] === "]") return { to: at + 1, value: "]" };
  const link = imageOrLink(source, at, limit);
  if (link) return link.value != null ? { to: link.to, value: link.value } : (link.image || link.generated) ? { to: link.to } : link;
  if (source.startsWith("^[", at)) {
    const end = group(source, at + 1, limit, "[", "]");
    if (end) {
      const body = source.slice(at + 2, end - 1);
      if (source[end] === "{" || body.includes("^[") || !body.trim()) return { to: end };
      return { to: end, bodyFrom: at + 2, bodyTo: end - 1, note: true };
    }
  }
  if (source[at] === "@" && source[at + 1] !== "{") {
    let to = markdownCitationEnd(source, at, limit);
    if (to != null) {
      while (to < limit && source[to] === "[") to = group(source, to, limit, "[", "]") ?? limit;
      return { to };
    }
  }
  const example = /^\(@[\w:-]+\)/.exec(rest), cite = /^@\{[^{}\r\n]+\}/.exec(rest);
  if (example || cite) return { to: at + (example || cite)[0].length };
  if (source.startsWith("{{<", at)) { const end = source.indexOf(">}}", at + 3); if (end >= 0 && end + 3 <= limit) return { to: end + 3 }; }
  if (source[at] === "`") { const to = markdownCodeEnd(source, at, limit); if (to != null) return { to }; }
  const entity = source[at] === "&" ? markdownEntityAt(source, at) : null;
  if (entity) return { to: at + entity.raw.length, value: entity.value };
  const smart = /^(?:---|--)/.exec(rest);
  if (smart) return { to: at + smart[0].length, value: smart[0] === "---" ? "—" : "–" };
  const attributes = attributesEnd(source, at, limit);
  if (attributes) return { to: attributes, hidden: true };
  for (const token of ["***", "__", "~~", "==", "^", "~"]) {
    if (!source.startsWith(token, at) || source[at - 1] === token[0] || source[at + token.length] === token[0] || /\s/.test(source[at + token.length] || " ")) continue;
    const script = scriptMark(styleMark("markdown", token));
    let end = at + token.length;
    while ((end = source.indexOf(token, end)) >= 0 && end < limit) {
      if (source[end - 1] !== "\\" && (script || !/\s/.test(source[end - 1])) && source[end + token.length] !== token[0]) {
        if (script && !/^(?:\\ |\\[^\s]|[^\s\\])*$/.test(source.slice(at + token.length, end))) return { to: end + token.length };
        return {
        to: end + token.length, bodyFrom: at + token.length, bodyTo: end, mark: styleMark("markdown", token),
        combinedEmphasis: token === "***",
        };
      }
      end += token.length;
    }
  }
  if (source[at] === "<" && !source.startsWith("<!--", at)) {
    const tag = /^<([A-Za-z][\w:-]*)\b[^>]*>/.exec(rest);
    if (tag) { const close = source.indexOf(`</${tag[1]}>`, at + tag[0].length); return { to: close >= 0 && close + tag[1].length + 3 <= limit ? close + tag[1].length + 3 : at + tag[0].length }; }
  }
  return null;
}

const listMarker = /^(?:[-+*]|(?:\(?)(?:\d+|[A-Za-z]|[ivxlcdmIVXLCDM]+|#)[.)])[ \t]+/;
export const markdownTableDivider = text => text.includes("|") && text.trim().replace(/^\|/, "").replace(/\|$/, "").split("|")
  .every(cell => /^[ \t]*:?-+:?[ \t]*$/.test(cell));
function followedByTable(source, at, limit) {
  let line = lineAt(source, at, limit);
  while (at < limit && !line.text.trim()) { at = line.to; line = lineAt(source, at, limit); }
  return line.text.includes("|") && line.to < limit && markdownTableDivider(lineAt(source, line.to, limit).text);
}

/** Bounded structural prefixes with independently owned literal bodies. */
export function markdownBlockAt(source, at, limit, continuation = false, afterTable = false) {
  const line = lineAt(source, at, limit), text = line.text;
  const opaque = to => ({ kind: "opaque", to });
  const item = (marker, role) => {
    const head = TASK_LINE.exec(text);
    const task = head ? { box: head[2], boxAt: at + head[0].length - 2 } : null;
    const bodyFrom = at + (head ? head[0].length + /^[ \t]*/.exec(text.slice(head[0].length))[0].length : marker.length);
    return { kind: "item", marker, to: line.to, bodyFrom, bodyTo: at + text.length,
      ...(task ? { task } : {}), ...(role ? { role } : {}) };
  };
  if (continuation && /^(?: {4}|\t)/.test(text)) {
    const indent = /^[ \t]+/.exec(text)[0];
    const nested = listMarker.exec(text.slice(indent.length)), marker = nested ? indent + nested[0] : null;
    if (marker) return item(marker, "item-continuation");
    return { kind: "prose", role: "item-continuation", to: line.to, bodyFrom: at + indent.length, bodyTo: at + text.length };
  }
  const caption = /^ {0,3}(?:Table:[ \t]*|:[ \t]+)/.exec(text);
  if (caption && (afterTable || followedByTable(source, line.to, limit))) return {
    kind: "prose", role: "table-caption", to: line.to, bodyFrom: at + caption[0].length, bodyTo: at + text.length,
  };
  const note = /^ {0,3}\[\^[^\]\r\n]+\]:[ \t]*/.exec(text);
  if (note) {
    const parts = [{ bodyFrom: at + note[0].length, bodyTo: at + text.length }];
    let to = line.to;
    while (to < limit) {
      const next = lineAt(source, to, limit), indent = /^(?: {4}|\t)[ \t]*/.exec(next.text);
      if (!indent) break;
      parts.push({ bodyFrom: to + indent[0].length, bodyTo: to + next.text.length });
      to = next.to;
    }
    return { kind: "container", role: "footnote", to, parts };
  }
  if (/^(?: {4}|\t)\S|^(?: {4}|\t)[ \t]+\S/.test(text)) {
    let to = line.to;
    while (to < limit) { const next = lineAt(source, to, limit); if (!/^(?: {4}|\t)/.test(next.text)) break; to = next.to; }
    return opaque(to);
  }
  if (/^ {0,3}\[[^\]\r\n]+\]:/.test(text)) {
    let to = line.to;
    while (to < limit) { const next = lineAt(source, to, limit); if (!/^(?: {4}|\t)/.test(next.text)) break; to = next.to; }
    return opaque(to);
  }
  if (/^ {0,3}{{</.test(text)) { const end = source.indexOf(">}}", at); return opaque(end >= 0 && end + 3 <= limit ? end + 3 : limit); }
  if (/^ {0,3}\\begin\{/.test(text)) { const env = latexEnvironment(source, at + /^ */.exec(text)[0].length); return opaque(env && env.end <= limit ? env.end : line.to); }
  // Listing captions are Markdown inside one literal HTML attribute.
  if (/^ {0,3}<Listing(?:[ \t]+[\w:-]+=(?:"[^"<>&\r\n]*"|'[^'<>&\r\n]*'))+[ \t]*>$/.test(text)) {
    const attrs = [...text.matchAll(/([\w:-]+)=("([^"<>]*)"|'([^'<>]*)')/g)];
    const captions = attrs.filter(match => match[1] === "caption");
    const close = /^ {0,3}<\/Listing>[ \t]*(?:\r?\n|$)/gm;
    close.lastIndex = line.to;
    const end = close.exec(source);
    if (captions.length === 1 && new Set(attrs.map(match => match[1])).size === attrs.length && end && close.lastIndex <= limit) {
      const caption = captions[0], bodyFrom = at + caption.index + caption[1].length + 2;
      return { kind: "container", role: "listing", to: close.lastIndex, bodyFrom,
        bodyTo: bodyFrom + (caption[3] ?? caption[4]).length, caption: { style: "html-attribute", quote: caption[2][0] } };
    }
  }
  if (/^ {0,3}<([A-Za-z][\w:-]*)\b/.test(text)) {
    const tag = /^ {0,3}<([A-Za-z][\w:-]*)\b/.exec(text)[1], end = source.indexOf(`</${tag}>`, at);
    return opaque(end >= 0 && end + tag.length + 3 <= limit ? end + tag.length + 3 : line.to);
  }
  if (/^ {0,3}---[ \t]*$/.test(text)) {
    const next = lineAt(source, line.to, limit);
    if (/^[A-Za-z][\w-]*\s*:/.test(next.text)) {
      const close = /^(?:---|\.\.\.)[ \t]*\r?$/gm; close.lastIndex = line.to;
      const end = close.exec(source); if (end && end.index < limit) return opaque(end.index + end[0].length);
    }
  }
  const image = imageOrLink(source, at, line.to);
  if (image?.image && !source.slice(image.to, line.to).trim()) return { kind: "container", role: "figure", to: image.to, bodyFrom: image.bodyFrom, bodyTo: image.bodyTo };
  const setext = line.to < limit ? lineAt(source, line.to, limit) : null;
  if (text.trim() && setext && /^ {0,3}(?:={3,}|-{3,})[ \t]*$/.test(setext.text)) return { kind: "heading", level: setext.text.trim()[0] === "=" ? 1 : 2, to: setext.to, bodyFrom: at, bodyTo: at + text.length };
  const heading = /^ {0,3}(#{1,6})[ \t]+/.exec(text);
  if (heading) {
    const suffix = /[ \t]+#+[ \t]*(?:\{[^{}]*\})?[ \t]*$/.exec(text);
    return { kind: "heading", level: heading[1].length, to: line.to, bodyFrom: at + heading[0].length, bodyTo: suffix ? at + suffix.index : at + text.length };
  }
  const quote = /^ {0,3}(?:>[ \t]?)+/.exec(text);
  if (quote && /^(?: {4}|\t)/.test(text.slice(quote[0].length))) return opaque(line.to);
  const marker = /^ {0,3}(?:>|\||%|[:~]|[-+*]|(?:\(?)(?:\d+|[A-Za-z]|[ivxlcdmIVXLCDM]+|#)[.)]|\(@[\w:-]+\))[ \t]+/.exec(text);
  if (quote) {
    const nested = listMarker.exec(text.slice(quote[0].length));
    if (nested) return item(quote[0] + nested[0]);
  }
  if (marker) {
    if (!/^ {0,3}(?:>|\||%)/.test(marker[0])) return item(marker[0]);
    return { kind: "prose", marker: marker[0], to: line.to, bodyFrom: at + marker[0].length, bodyTo: at + text.length };
  }
  if (/^(?: {0,3}(?:[-*_][ \t]*){3,}|[ \t]*\. \. \.[ \t]*)$/.test(text)) return opaque(line.to);
  return null;
}
