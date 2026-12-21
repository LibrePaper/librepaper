/**
 * Reference and citation tables read from preview output, for the Visual editor.
 *
 * Pure string work with no DOM: the preview's HTML (or the LaTeX .aux files) is
 * scanned with regular expressions, because the markup is machine-generated and
 * the unit tests run in plain node. Every export returns an empty table on odd
 * input and never throws.
 *
 * `commands` maps the trimmed source of a citation or LaTeX command to its displayed text.
 * @typedef {{ refs: Map<string,string>, cites: Map<string,string>, commands: Map<string,string> }} Resolved
 */

const MAX_HTML = 20 * 1024 * 1024;
const WINDOW = 6000;
const GROUP_LIMIT = 10000;
const CITE_TEXT_LIMIT = 200;

const CROSSREF_ID = /^(?:fig|tbl|eq|sec|lst|thm|lem|cor|prp|cnj|def|exm|exr|rem|alg)-[\p{L}\p{N}_:.-]+$/u;
const ID_ATTR = /\sid\s*=\s*"([^"]*)"/g;
const NAMED = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };

/**
 * Yields anchor elements without asking a lazy regexp to backtrack through
 * the rest of a malformed document. Preview HTML is trusted to be ordinary
 * HTML, but an unclosed anchor can otherwise make every viewer spend
 * quadratic time searching for a closing tag.
 * @param {string} html
 */
function* elementsIn(html, name) {
  const tags = new RegExp(`<\\/?${name}\\b[^<>]*>`, "gi");
  /** @type {{ attrs: string, index: number, inner: number } | null} */
  let open = null;
  let depth = 0;
  let tag;
  while ((tag = tags.exec(html))) {
    if (tag[0][1] === "/") {
      if (name === "span" && depth > 1) {
        depth--;
        continue;
      }
      const start = open;
      open = null;
      depth = 0;
      if (!start) continue;
      yield [
        html.slice(start.index, tag.index + tag[0].length),
        start.attrs,
        html.slice(start.inner, tag.index),
      ];
    } else if (!tag[0].endsWith("/>") && !tag[0].endsWith(" />")) {
      if (name === "span" && open) {
        depth++;
      } else {
        // Anchors are not nested. A new opening tag invalidates an unclosed
        // prior one, keeping that scan disjoint and linear on malformed input.
        open = { attrs: tag[0].slice(name.length + 1, -1), index: tag.index, inner: tag.index + tag[0].length };
        depth = 1;
      }
    }
  }
}

function* anchorsIn(html) { yield* elementsIn(html, "a"); }
function* spansIn(html) { yield* elementsIn(html, "span"); }

/** @returns {Resolved} */
export function emptyRefs() {
  return { refs: new Map(), cites: new Map(), commands: new Map() };
}

/**
 * A table as plain arrays of [key, text] pairs, for a store that is not
 * trusted to keep Maps. Null stays null: it means the page carried no table.
 * @param {Resolved | null} table
 */
export function tableEntries(table) {
  if (!table) return null;
  return {
    refs: [...table.refs],
    cites: [...table.cites],
    commands: [...table.commands],
  };
}

/**
 * The inverse of `tableEntries`. Anything malformed is dropped rather than
 * thrown on, so a damaged record reads as a page with fewer references.
 * @param {unknown} entries
 * @returns {Resolved | null}
 */
export function tableFromEntries(entries) {
  if (entries === null) return null;
  if (!entries || typeof entries !== "object") return emptyRefs();
  const map = (list) => new Map(
    (Array.isArray(list) ? list : [])
      .filter((pair) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string"),
  );
  const value = /** @type {Record<string, unknown>} */ (entries);
  return { refs: map(value.refs), cites: map(value.cites), commands: map(value.commands) };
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
  for (const match of anchorsIn(html)) {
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
  const anchors = [...anchorsIn(inner)].filter(anchor => attr(anchor[1], "role") === "doc-biblioref");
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

function collectCitations(html, cites, commands) {
  for (const match of spansIn(html)) {
    if (!classList(match[1]).includes("citation")) continue;
    const keys = (attr(match[1], "data-cites") ?? "").split(/\s+/).filter(Boolean);
    if (!keys.length) continue;
    const text = keys.length === 1 ? singleCitationText(match[2]) : null;
    if (text) {
      const key = keys[0];
      const rendered = plain(match[2]);
      const wrapped = (rendered.startsWith("(") && rendered.endsWith(")")) ||
        (rendered.startsWith("[") && rendered.endsWith("]"));
      // Keep the unwrapped label for groups. A narrative form such as
      // Smith (2020) is only valid for a bare citation.
      if (wrapped || !cites.has(key)) cites.set(key, text);
      if (wrapped) commands.set(`[@${key}]`, rendered[0] + text + rendered.at(-1));
      else commands.set(`@${key}`, text);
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
    const commands = new Map();
    collectCitations(html, cites, commands);
    return { refs, cites, commands };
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
    for (const match of anchorsIn(html)) {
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
    return { refs, cites: new Map(), commands: new Map() };
  } catch {
    return emptyRefs();
  }
}

const LATEXML_POSITION = /^(\d+):(\d+):(\d+)-(\d+):(\d+):(\d+)$/;
const LATEX_COMMAND_AT_END = /\\(ref|eqref|autoref|cref|Cref|crefrange|Crefrange|cite|citep|citet|parencite|textcite|autocite|citeauthor|citeyear)\*?(\[[^\]]*\]){0,2}\{([^{}]*)\}$/;
const LATEX_LINKED_COMMANDS = new Set(["autoref", "cref", "Cref", "crefrange", "Crefrange"]);
const LATEX_AUTHOR_YEAR = new Set(["citet", "textcite", "citeauthor", "citeyear"]);

/**
 * The LaTeXML reference and cite elements that carry a source position, in document
 * order, grouped by that position (a \cref with two keys is two anchors sharing one).
 * @returns {Map<string, Array<{ kind: "ref" | "cite", sourcepos: string, start: number, end: number, inner: string }>>}
 */
function latexmlGroups(html) {
  const groups = new Map();
  for (const match of html.matchAll(/<(a|span|cite)\b([^>]*)>/gi)) {
    const name = match[1].toLowerCase();
    const sourcepos = attr(match[2], "data-sourcepos");
    if (!sourcepos) continue;
    const classes = classList(match[2]);
    const kind = name === "cite" ? (classes.includes("ltx_cite") ? "cite" : null) : (classes.includes("ltx_ref") ? "ref" : null);
    if (!kind) continue;
    const start = match.index;
    const innerStart = start + match[0].length;
    const inner = innerOf(html, innerStart, name);
    const closing = innerStart + inner.length;
    if (!html.startsWith(`</${name}`, closing)) continue;
    const end = html.indexOf(">", closing);
    if (end < 0) continue;
    if (!groups.has(sourcepos)) groups.set(sourcepos, []);
    groups.get(sourcepos).push({ kind, sourcepos, start, end: end + 1, inner });
  }
  return groups;
}

/** The number a LaTeXML reference shows: the last word of its last ltx_ref_tag, parentheses dropped; or null. */
function refNumber(inner) {
  let value = null;
  for (const tag of spansIn(inner)) {
    if (classList(tag[1]).includes("ltx_ref_tag")) value = tag[2];
  }
  if (value === null) return null;
  const word = (plain(value).split(" ").pop() ?? "").replace(/^\((.*)\)$/, "$1").trim();
  return word || null;
}

/** The refnum of one bibliography item ("Knuth (1984)" for bib.bib1), brackets dropped, or null. */
function bibRefnum(html, id) {
  const at = new RegExp(`\\sid\\s*=\\s*"${escapeRegExp(id)}"`).exec(html);
  if (!at) return null;
  const from = at.index + at[0].length;
  const rest = html.slice(from, from + WINDOW);
  const next = rest.search(/\sid\s*=/);
  const span = spanWithClass(next >= 0 ? rest.slice(0, next) : rest, "ltx_role_refnum");
  const text = span ? plain(span.inner).replace(/^\[(.*)\]$/, "$1").trim() : "";
  return text || null;
}

/** A single-key cite's text without one wrapping pair of parentheses or brackets. */
function unwrapCite(text) {
  const wrapped = /^\((.*)\)$/.exec(text) ?? /^\[(.*)\]$/.exec(text);
  return (wrapped ? wrapped[1] : text).trim();
}

/**
 * Reference, citation and whole-command texts from LaTeXML HTML. Each reference or
 * cite element carries a `data-sourcepos` point, which is read against `texts[sources[T]]`
 * to find the LaTeX command that ends there. `sources` may hold null entries.
 * @param {string} html
 * @param {Record<string,string>} texts
 * @param {Array<string | null>} sources
 * @returns {Resolved}
 */
export function refsFromLatexmlHtml(html, texts, sources) {
  if (!usable(html) || !texts || typeof texts !== "object" || !Array.isArray(sources)) return emptyRefs();
  try {
    const refs = new Map();
    const cites = new Map();
    const commandMap = new Map();
    const lines = new Map();
    for (const items of latexmlGroups(html).values()) {
      const position = LATEXML_POSITION.exec(items[0].sourcepos);
      if (!position || position[1] !== position[4] || position[2] !== position[5]) continue;
      const path = sources[Number(position[1])];
      if (typeof path !== "string" || !Object.prototype.hasOwnProperty.call(texts, path) || typeof texts[path] !== "string") continue;
      if (!lines.has(path)) lines.set(path, texts[path].split("\n"));
      const line = lines.get(path)[Number(position[2]) - 1];
      const column = Number(position[6]);
      if (typeof line !== "string" || column < 1) continue;
      // A stale position, or a user macro, does not end in a known command: skip it.
      const command = LATEX_COMMAND_AT_END.exec(line.slice(0, column - 1));
      if (!command) continue;
      const name = command[1];
      const source = command[0].trim();
      const keys = command[3].split(",").map(key => key.trim());
      if (keys.some(key => !key)) continue;
      if (items.some(item => item.kind === "cite")) {
        readCite(items, { name, keys, source, html, cites, commandMap });
      } else {
        readRef(items, { name, keys, source, html, refs, commandMap });
      }
    }
    return { refs, cites, commands: commandMap };
  } catch {
    return emptyRefs();
  }
}

/** Reads the anchors of one \ref-like command group into refs and commands. */
function readRef(items, { name, keys, source, html, refs, commandMap }) {
  const texts = items.map(item => plain(item.inner));
  // A missing label has empty text: the whole command is skipped.
  if (texts.some(text => !text)) return;
  if ((name === "ref" || name === "eqref") && keys.length === 1 && items.length === 1) {
    if (!refs.has(keys[0])) refs.set(keys[0], texts[0]);
    return;
  }
  if (keys.length === items.length) {
    items.forEach((item, index) => {
      const number = refNumber(item.inner);
      if (number && !refs.has(keys[index])) refs.set(keys[index], number);
    });
  }
  if (LATEX_LINKED_COMMANDS.has(name) && !commandMap.has(source)) {
    const text = plain(html.slice(items[0].start, items[items.length - 1].end));
    if (text) commandMap.set(source, text);
  }
}

/**
 * Reads one cite element. The whole command gets the preview's displayed text, parentheses,
 * brackets, notes and separators included. Per-key cites entries keep the bare label for other commands.
 */
function readCite(items, { name, keys, source, html, cites, commandMap }) {
  const cite = items.find(item => item.kind === "cite");
  if (!cite || items.length !== 1) return;
  // A missing citation anywhere inside leaves the whole command unresolved.
  if (/\bltx_missing_citation\b/.test(cite.inner)) return;
  const text = plain(cite.inner);
  if (!text) return;
  const anchors = [...anchorsIn(cite.inner)]
    .map(match => ({ id: (attr(match[1], "href") ?? "").replace(/^#/, ""), text: plain(match[2]) }))
    .filter(anchor => anchor.id.startsWith("bib."));
  // One bibliography anchor per key, in order. A cite without anchors keeps its text but adds no keys.
  if (anchors.length && (anchors.length !== keys.length || anchors.some(anchor => !anchor.text))) return;
  if (!commandMap.has(source)) commandMap.set(source, text);
  if (keys.length === 1) {
    if (anchors.length && !LATEX_AUTHOR_YEAR.has(name) && !source.includes("[") && !cites.has(keys[0])) {
      cites.set(keys[0], unwrapCite(text));
    }
    return;
  }
  anchors.forEach((anchor, index) => {
    if (cites.has(keys[index])) return;
    cites.set(keys[index], bibRefnum(html, anchor.id) ?? anchor.text);
  });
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
    return { refs, cites, commands: new Map() };
  } catch {
    return emptyRefs();
  }
}
