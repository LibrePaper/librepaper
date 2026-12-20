/**
 * Reference and citation tables read from preview output, for the Visual editor.
 *
 * Pure string work with no DOM: the preview's HTML (or the LaTeX .aux files) is
 * scanned with regular expressions, because the markup is machine-generated and
 * the unit tests run in plain node. Every export returns an empty table on odd
 * input and never throws.
 *
 * @typedef {{ refs: Map<string,string>, cites: Map<string,string> }} Resolved
 */

const MAX_HTML = 20 * 1024 * 1024;
const WINDOW = 6000;
const GROUP_LIMIT = 10000;
const CITE_TEXT_LIMIT = 200;

const CROSSREF_ID = /^(?:fig|tbl|eq|sec|lst|thm|lem|cor|prp|cnj|def|exm|exr|rem|alg)-[\p{L}\p{N}_:.-]+$/u;
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const SPAN = /<span\b([^>]*)>([\s\S]*?)<\/span\s*>/gi;
const ID_ATTR = /\sid\s*=\s*"([^"]*)"/g;
const NAMED = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };

/** @returns {Resolved} */
export function emptyRefs() {
  return { refs: new Map(), cites: new Map() };
}

function usable(text) {
  return typeof text === "string" && text.length <= MAX_HTML;
}

/** Decodes the entities a preview writes: named ones and numeric &#NNN; / &#xHH;. One pass, so no double decoding. */
function decode(text) {
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      const valid = Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
      return valid ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body] ?? whole;
  });
}

/** The visible text of a fragment of markup: tags removed first, then entities decoded, whitespace collapsed. */
function plain(markup) {
  return decode(markup.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

/** One attribute's decoded value from an opening tag's attribute text, or null. */
function attr(attrs, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return match ? decode(match[1] ?? match[2]) : null;
}

function classList(attrs) {
  return (attr(attrs, "class") ?? "").split(/\s+/);
}

/** The first span in `text` whose class list has `className`: its attribute text and inner markup. */
function spanWithClass(text, className) {
  const match = new RegExp(`<span\\b([^>]*\\bclass\\s*=\\s*"[^"]*\\b${className}\\b[^"]*"[^>]*)>([\\s\\S]*?)</span\\s*>`).exec(text);
  return match ? { attrs: match[1], inner: match[2] } : null;
}

/** "Figure 1." becomes "Figure 1". */
function cleanCaption(text) {
  return text.replace(/[.:]\s*$/, "").trim();
}

/** Markup inside an element that starts at `start` (just after its opening tag), up to its matching close tag. */
function innerOf(html, start, name) {
  const limit = Math.min(html.length, start + 4000);
  const tags = new RegExp(`<(/?)${name}\\b[^>]*>`, "gi");
  tags.lastIndex = start;
  let depth = 1;
  let match;
  while ((match = tags.exec(html)) && match.index < limit) {
    if (match[1]) {
      depth -= 1;
      if (depth === 0) return html.slice(start, match.index);
    } else if (!match[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return html.slice(start, limit);
}

/** Link texts per Quarto crossref id: the longest one seen for each href. */
function linkTexts(html) {
  const links = new Map();
  for (const match of html.matchAll(ANCHOR)) {
    const classes = classList(match[1]);
    if (!classes.some(name => name === "crossref" || name === "quarto-crossref")) continue;
    const href = attr(match[1], "href");
    if (!href || !href.startsWith("#")) continue;
    const id = href.slice(1);
    if (!CROSSREF_ID.test(id)) continue;
    const text = plain(match[2]);
    if (!text || text.startsWith("?")) continue;
    if (!links.has(id) || text.length > links.get(id).length) links.set(id, text);
  }
  return links;
}

/** Display text of one target, read from the window of markup that follows its id. */
function targetText(id, scope) {
  if (id.startsWith("eq-")) {
    const number = spanWithClass(scope, "equation-number");
    const value = number ? plain(number.inner).replace(/^\(/, "").replace(/\)$/, "").trim() : "";
    return value ? `Equation ${value}` : null;
  }
  if (id.startsWith("sec-")) {
    const section = spanWithClass(scope, "section-number");
    const value = section ? (attr(section.attrs, "data-number") ?? plain(section.inner)).trim() : "";
    return value ? `Section ${value}` : null;
  }
  const label = spanWithClass(scope, "caption-label");
  const value = label ? cleanCaption(plain(label.inner)) : "";
  return value || null;
}

/** Target texts per Quarto crossref id present in the HTML. */
function targetTexts(html) {
  const targets = new Map();
  for (const match of html.matchAll(ID_ATTR)) {
    const id = match[1];
    if (!CROSSREF_ID.test(id) || targets.has(id)) continue;
    const start = match.index + match[0].length;
    const rest = html.slice(start, start + WINDOW);
    const next = rest.search(/\sid\s*=/);
    const text = targetText(id, next >= 0 ? rest.slice(0, next) : rest);
    if (text) targets.set(id, text);
  }
  return targets;
}

/** The short text of a single-key citation from its one bibliography anchor, locator removed, or null. */
function singleCitationText(inner) {
  const anchors = [...inner.matchAll(ANCHOR)].filter(anchor => attr(anchor[1], "role") === "doc-biblioref");
  if (anchors.length !== 1) return null;
  let text = plain(anchors[0][2]);
  // Strip only a wrapping pair: narrative "Smith (2020)" keeps its parentheses.
  const wrapped = /^\((.*)\)$/.exec(text) ?? /^\[(.*)\]$/.exec(text);
  if (wrapped) text = wrapped[1].trim();
  text = text
    .replace(/,\s*(?:pp?|chap)\.\s.*$/i, "")
    .trim();
  return text && text.length <= CITE_TEXT_LIMIT ? text : null;
}

/** "1" for a numbered entry, "Author Year" for an author-year entry, else null. */
function entryLabel(text) {
  const numbered = /^\[(\d{1,4})\]/.exec(text) ?? /^(\d{1,3})\.\s/.exec(text);
  if (numbered) return numbered[1];
  const comma = text.indexOf(",");
  if (comma <= 0) return null;
  const family = text.slice(0, comma).trim();
  const year = /\b(\d{4})\b/.exec(text);
  if (!year || !/^\p{L}[\p{L}'\u2019 -]{0,39}$/u.test(family)) return null;
  return `${family} ${year[1]}`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The short text of one key from the reference list entry with id "ref-KEY", or null. */
function referenceText(html, key) {
  const id = new RegExp(`\\sid\\s*=\\s*"ref-${escapeRegExp(key)}"`).exec(html);
  if (!id) return null;
  const open = html.lastIndexOf("<", id.index);
  const tag = open >= 0 ? /^<([a-zA-Z][\w-]*)/.exec(html.slice(open, open + 32)) : null;
  const end = html.indexOf(">", id.index);
  if (!tag || end < 0) return null;
  return entryLabel(plain(innerOf(html, end + 1, tag[1])));
}

function collectCitations(html, cites) {
  for (const match of html.matchAll(SPAN)) {
    if (!classList(match[1]).includes("citation")) continue;
    const keys = (attr(match[1], "data-cites") ?? "").split(/\s+/).filter(Boolean);
    if (!keys.length) continue;
    const text = keys.length === 1 ? singleCitationText(match[2]) : null;
    if (text) {
      if (!cites.has(keys[0])) cites.set(keys[0], text);
      continue;
    }
    for (const key of keys) {
      if (cites.has(key)) continue;
      const entry = referenceText(html, key);
      if (entry) cites.set(key, entry);
    }
  }
}

/**
 * Reference and citation texts from Markdown or Quarto preview HTML.
 * @param {string} html
 * @returns {Resolved}
 */
export function refsFromQuartoHtml(html) {
  if (!usable(html)) return emptyRefs();
  try {
    const refs = new Map();
    const cites = new Map();
    const links = linkTexts(html);
    const targets = targetTexts(html);
    for (const id of new Set([...targets.keys(), ...links.keys()])) {
      const target = targets.get(id) ?? null;
      const link = links.get(id) ?? null;
      // Equations keep the wording of their crossref links; everything else takes the target's own text.
      const text = id.startsWith("eq-") ? (link ?? target) : (target ?? link);
      if (text) refs.set(id, text);
    }
    collectCitations(html, cites);
    return { refs, cites };
  } catch {
    return emptyRefs();
  }
}

const TYPST_POSITION = /^(\d+):(\d+):(\d+)-(\d+):(\d+):(\d+)$/;
const TYPST_LABEL = /^@([\p{L}\p{N}_][\p{L}\p{N}_.:-]*)(?:\[[^\]]*\])?$/u;
const LABEL_IN_LINE = /@([\p{L}\p{N}_][\p{L}\p{N}_.:-]*)/gu;

/**
 * The label a Typst reference names, found from its source position, or null.
 * Columns are 1-based; the end column is tried both as inclusive and as exclusive.
 * When the slice is not "@label", the labels that start between the columns must be exactly one.
 */
function labelAt(lines, lineNumber, from, to) {
  const line = lines[lineNumber - 1];
  if (typeof line !== "string" || from < 1 || to < from) return null;
  for (const end of [to, to - 1]) {
    const match = TYPST_LABEL.exec(line.slice(from - 1, end));
    // Like Typst, a trailing "." or ":" ends the sentence, not the label.
    if (match) return match[1].replace(/[.:]+$/, "");
  }
  const labels = new Set();
  for (const match of line.matchAll(LABEL_IN_LINE)) {
    if (match.index >= from - 1 && match.index < to) labels.add(match[1].replace(/[.:]+$/, ""));
  }
  return labels.size === 1 ? [...labels][0] : null;
}

/**
 * Reference texts from Typst `compile_html` output. `texts` is the captured project
 * ({ [path]: string }); `sources` maps each `data-sourcepos` tag to a project path, or null.
 * Citations are not read from Typst output, so `cites` stays empty.
 * @param {string} html
 * @param {Record<string,string>} texts
 * @param {Array<string | null>} sources
 * @returns {Resolved}
 */
export function refsFromTypstHtml(html, texts, sources) {
  if (!usable(html) || !texts || typeof texts !== "object" || !Array.isArray(sources)) return emptyRefs();
  try {
    const refs = new Map();
    const lines = new Map();
    for (const match of html.matchAll(ANCHOR)) {
      const sourcepos = attr(match[1], "data-sourcepos");
      const position = sourcepos ? TYPST_POSITION.exec(sourcepos) : null;
      if (!position || position[1] !== position[4] || position[2] !== position[5]) continue;
      const path = sources[Number(position[1])];
      if (typeof path !== "string" || !Object.prototype.hasOwnProperty.call(texts, path) || typeof texts[path] !== "string") continue;
      if (!lines.has(path)) lines.set(path, texts[path].split("\n"));
      const label = labelAt(lines.get(path), Number(position[2]), Number(position[3]), Number(position[6]));
      const text = plain(match[2]);
      if (!label || !text || text === "?" || refs.has(label)) continue;
      refs.set(label, text);
    }
    return { refs, cites: new Map() };
  } catch {
    return emptyRefs();
  }
}

/** Skips whitespace from `index` and returns the next index. */
function skipSpace(text, index) {
  let at = index;
  while (at < text.length && /\s/.test(text[at])) at += 1;
  return at;
}

/** The brace-balanced group that opens at `start`: its inner text and the index after it, or null. */
function group(text, start) {
  if (text[start] !== "{") return null;
  let depth = 0;
  const limit = Math.min(text.length, start + GROUP_LIMIT);
  for (let i = start; i < limit; i += 1) {
    const char = text[i];
    if (char === "\\") {
      i += 1;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return { value: text.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}

/** The inner texts of the consecutive brace groups in `text`; empty when it is not braced. */
function groupsOf(text) {
  const groups = [];
  let at = skipSpace(text, 0);
  while (text[at] === "{") {
    const next = group(text, at);
    if (!next) break;
    groups.push(next.value);
    at = skipSpace(text, next.end);
  }
  return groups;
}

/** Drops \relax and \protect, braces and extra spaces. */
function cleanValue(text) {
  return text.replace(/\\relax\b/g, "").replace(/\\protect\b/g, "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/** Every `\name{key}{value}` in `text` as { key, value }, where value is the inner text of the second group. */
function commands(text, name) {
  const found = [];
  let at = text.indexOf(name);
  while (at >= 0) {
    const after = at + name.length;
    if (after < text.length && !/[A-Za-z@]/.test(text[after])) {
      const key = group(text, skipSpace(text, after));
      const value = key ? group(text, skipSpace(text, key.end)) : null;
      if (key && value) found.push({ key: key.value.trim(), value: value.value });
    }
    at = text.indexOf(name, after);
  }
  return found;
}

/**
 * Reference and citation texts from LaTeX .aux files (main file first, then nested ones).
 * @param {string[]} auxTexts
 * @returns {Resolved}
 */
export function refsFromAux(auxTexts) {
  if (!Array.isArray(auxTexts)) return emptyRefs();
  try {
    const refs = new Map();
    const cites = new Map();
    let total = 0;
    for (const text of auxTexts) {
      if (typeof text !== "string") continue;
      total += text.length;
      if (total > MAX_HTML) break;
      for (const { key, value } of commands(text, "\\newlabel")) {
        if (!key || key.endsWith("@cref") || key.startsWith("tocindent") || key.startsWith("sub@")) continue;
        const number = cleanValue(groupsOf(value)[0] ?? "");
        if (number) refs.set(key, number);
      }
      for (const { key, value } of commands(text, "\\bibcite")) {
        if (!key) continue;
        const parts = groupsOf(value);
        let entry;
        if (!parts.length) {
          entry = cleanValue(value);
        } else {
          // natbib: {label}{year}{author}{extra}; an author group gives "Author Year".
          const author = cleanValue(parts[2] ?? "");
          const year = cleanValue(parts[1] ?? "");
          entry = author && year ? `${author} ${year}` : cleanValue(parts[0] ?? "");
        }
        if (entry) cites.set(key, entry);
      }
    }
    return { refs, cites };
  } catch {
    return emptyRefs();
  }
}
