// Keys whose values are prose or names for a reader. Values that a program interprets, such as
// identifiers, addresses on a network, dates and settings, stay out, and so does any unknown key.
const editable = new Set(["title", "subtitle", "author", "authors", "affiliations", "abstract", "description", "keywords", "funding"]);
const readable = new Set(["name", "given", "family", "literal", "dropping-particle", "non-dropping-particle",
  "affiliation", "affiliations", "department", "address", "city", "state", "region", "country", "statement"]);
// Quarto project settings are hidden, except the text at these exact paths. A list adds a "-" step.
const settings = new Set(["format", "website", "book"]);
const titles = /^(?:format>revealjs>footer|website>sidebar(?:>-)?(?:>contents>-)+>section|book>title|book>chapters>->part)$/;
const shown = path => titles.test(path) ||
  path.split(">").every((key, index) => index ? key === "-" || readable.has(key) : editable.has(key));
// Assign title-block roles only to text that represents names, not addresses or other details.
function nameRole(path) {
  if (/^authors?(?:>-)*(?:>name)?(?:>(?:given|family|literal|dropping-particle|non-dropping-particle))?$/.test(path)) return "author";
  if (/^(?:authors?(?:>-)*>)?affiliations?(?:>-)*(?:>name)?$/.test(path)) return "affiliation";
  return null;
}
// A book part or a sidebar section may name a file instead of a title: a document extension, a path or an address.
// A slash alone is a path only in one unbroken word, so "A/B testing" stays a title.
const files = /^(?:~|\.{1,2})?[\\/]|^\S*[\\/]\S*$|:\/\/|^(?:mailto:|www\.)|\.(?:qmd|r?mdx?|r?markdown|ipynb|x?html?|pdf|docx?|odt|pptx?|epub|tex|typ|txt|rst|org|py|jl|r)(?:[?#].*)?$/i;
const namesFile = ({ style }, text) => files.test((style === "double" ? text.replace(/\\(["\\])/g, "$1")
  : style === "single" ? text.replace(/''/g, "'") : text).trim());
const keyed = /^([A-Za-z_][\w. -]*?) *:(?= |$)/;
const control = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/;
// Plain spellings that YAML 1.1 or 1.2 readers turn into something other than text.
const resolved = /^(?:~|null|true|false|yes|no|on|off|y|n|=|[-+]?\.(?:inf|nan)|[-+.]?\d[\d_.,:e+\-tz ]*|[-+]?0[xob][\da-f_]+)$/i;

/** Whether trimmed native bytes read as one plain scalar of any type. */
const plain = value => value !== "" && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(value) && !/: |:$| #/.test(value);
/** Whether native bytes are one literal value of this style, without other escapes. */
function literal(style, text) {
  if (control.test(text)) return false;
  if (style === "double") return /^(?:[^"\\]|\\["\\])*$/.test(text);
  if (style === "single") return /^(?:[^']|'')*$/.test(text);
  if (style === "block") return /^[^ ]/.test(text);
  // Edge spaces are separators that YAML drops; keeping them lets a word be typed after one.
  const value = text.replace(/^ +| +$/g, "");
  return plain(value) && !resolved.test(value);
}
function parts(source, { from, to, style }) {
  const result = [], escapes = style === "double" ? /\\(["\\])/g : /'(')/g;
  let at = from;
  for (const match of style === "double" || style === "single" ? source.slice(from, to).matchAll(escapes) : []) {
    const start = from + match.index;
    if (start > at) result.push({ from: at, to: start });
    at = start + 2;
    result.push({ from: start, to: at, value: match[1] });
  }
  if (at < to || !result.length) result.push({ from: at, to });
  return result;
}
/** The single-line scalar after a `key:` or `-` indicator. */
function scalar(source, from, to) {
  const text = source.slice(from, to);
  const quoted = /^( +)(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')(?= *$| +#)/.exec(text);
  if (quoted) {
    const start = from + quoted[1].length + 1;
    return { from: start, to: start + (quoted[2] ?? quoted[3]).length, style: quoted[2] != null ? "double" : "single" };
  }
  const comment = text.indexOf(" #");
  return /^ ./.test(text) && comment !== 0 ? { from: from + 1, to: comment < 0 ? to : from + comment, style: "plain" } : null;
}
/**
 * The scalars that a nested block holds at shown paths only, or null when
 * any line, readable or not, is more than a key, a dash and a one-line scalar.
 */
function nested(source, root, lines) {
  /** @type {{indent: number, keys: Set<string> | null, path: string}[]} Open mappings, and sequences without keys. */
  const stack = [{ indent: 0, keys: new Set(), path: "" }];
  const found = [];
  /** @type {string | null} The path of the value still expected; null when none is expected. */
  let next = root;
  for (const line of lines) {
    const { text } = line;
    if (control.test(text)) return null;
    let column = text.search(/[^ ]/), body = -1;
    while (column < text.length) {
      const rest = text.slice(column), key = keyed.exec(rest), dash = /^-(?: +|$)/.exec(rest);
      if (!key && !dash) break;
      let top = stack[stack.length - 1];
      // A sequence may share its parent key's indentation, so a key there ends it.
      while (top.indent > column || top.indent === column && key && !top.keys) {
        stack.pop();
        next = null;
        top = stack[stack.length - 1];
      }
      if (top.indent < column || dash && top.keys) {
        if (next == null) return null;
        top = { indent: column, keys: key ? new Set() : null, path: key ? next : next + ">-" };
        stack.push(top);
      }
      if (key) {
        if (!top.keys || top.keys.has(key[1])) return null;
        top.keys.add(key[1]);
        next = `${top.path}>${key[1]}`;
        body = column + key[0].length;
        break;
      }
      next = top.path;
      body = column + 1;
      column += dash?.[0].length ?? 0;
    }
    if (body < 0) return null;
    if (!text.slice(body).trim()) continue;
    const yaml = scalar(source, line.from + body, line.to);
    if (!yaml || yaml.style === "plain" && !plain(source.slice(yaml.from, yaml.to).trim())) return null;
    const noFile = />(?:section|part)$/.test(next);
    if (shown(next) && !(noFile && namesFile(yaml, source.slice(yaml.from, yaml.to)))) {
      found.push({ block: line, yaml: { ...yaml, noFile }, path: next });
    }
    next = null;
  }
  return found.length ? found : null;
}
/** Each editable line of one entry, or null when any part is not a proven literal. */
function values(source, entry) {
  const head = source.slice(entry.body, entry.headTo), lines = entry.lines.filter(line => line.text.trim());
  let found = null;
  if (settings.has(entry.key) && head.trim()) return null;
  if (!lines.length) found = [{ block: { from: entry.from, to: entry.headTo }, yaml: scalar(source, entry.body, entry.headTo) }];
  else if (/^ +[|>][-+]?(?: *| +#.*)$/.test(head)) {
    const indent = lines[0].text.search(/[^ ]/);
    if (entry.lines.some(line => line.text.trim() ? line.text.search(/[^ ]/) !== indent : line.text.length > indent)) return null;
    found = lines.map(line => ({ block: line, yaml: { from: line.from + indent, to: line.to, style: "block" } }));
  } else if (!head.trim()) found = nested(source, entry.key, lines);
  return found?.every(({ yaml }) => yaml && literal(yaml.style, source.slice(yaml.from, yaml.to))) ? found : null;
}
/** Literal scalar slices shared with cell option prose; no YAML evaluation. */
export function yamlLiteral(source, from, to, style = null) {
  const yaml = style ? { from, to, style } : scalar(source, from, to);
  return yaml && literal(yaml.style, source.slice(yaml.from, yaml.to)) ? { yaml, parts: parts(source, yaml) } : null;
}
/** A hidden quoted or flow value must close, or it could own the lines after it. */
function closed(value) {
  if (/^["']/.test(value)) return /^(?:"(?:[^"\\]|\\[^])*"|'(?:[^']|'')*')\s*(?:#.*)?$/.test(value);
  if (!/^[[{]/.test(value)) return true;
  const bare = value.replace(/"(?:[^"\\]|\\[^])*"|'[^']*'|\s#.*/g, "");
  return bare.replace(/[^[{]/g, "").length === bare.replace(/[^\]}]/g, "").length;
}

/**
 * Literal lines of the editable entries in leading front matter whose
 * closing `---` starts at `close`. Null keeps the whole block one object.
 * Project settings count only in Quarto.
 */
export function yamlFrontMatter(source, close, format) {
  const open = /^---[ \t]*\r?\n(?=\S)/.exec(source), entries = [], seen = new Set();
  if (!open) return null;
  let entry = null;
  for (let at = open[0].length; at < close;) {
    const newline = source.indexOf("\n", at);
    if (newline < 0 || newline >= close) return null;
    const to = newline > at && source[newline - 1] === "\r" ? newline - 1 : newline, text = source.slice(at, to);
    const key = keyed.exec(text);
    if (key) {
      if (seen.has(key[1])) return null;
      seen.add(key[1]);
      entry = { key: key[1], from: at, to, headTo: to, body: at + key[0].length, lines: [] };
      entries.push(entry);
    } else if (text.startsWith("#")) entry = null;
    else if (entry && (!text || text[0] === " " || /^-(?: |$)/.test(text) && !source.slice(entry.body, entry.headTo).trim())) {
      entry.lines.push({ from: at, to, text });
      if (text.trim()) entry.to = to;
    } else if (text) return null;
    at = newline + 1;
  }
  if (entries.some(item => !closed(source.slice(item.body, item.to).trim()))) return null;
  const blocks = entries.filter(item => editable.has(item.key) || format === "quarto" && settings.has(item.key)).flatMap(item => {
    const found = values(source, item);
    if (!found) return settings.has(item.key) ? [] : [{ kind: "opaque", from: item.from, to: item.to, yaml: null, parts: [] }];
    const kind = item.key === "title" && item.to === item.headTo ? "heading" : "metadata";
    const titleRole = item.to === item.headTo && ["title", "subtitle"].includes(item.key) ? item.key : null;
    return found.map(({ block, yaml, path = item.key }) => {
      const role = titleRole ?? nameRole(path);
      return { kind, ...(role ? { role } : {}), from: block.from, to: block.to, yaml, parts: parts(source, yaml) };
    });
  });
  return blocks.some(block => block.yaml) ? blocks : null;
}

/** Spell typed text in the value's own style, or refuse if it would read back differently. */
export function encodeYamlEdit(source, { yaml }, from, to, text) {
  const insert = yaml.style === "double" ? text.replace(/["\\]/g, "\\$&") : yaml.style === "single" ? text.replace(/'/g, "''") : text;
  const value = source.slice(yaml.from, from) + insert + source.slice(to, yaml.to);
  if (yaml.noFile && namesFile(yaml, value)) return null;
  if (literal(yaml.style, value)) return { from, to, insert, caret: from + insert.length };
  if (yaml.noQuote || yaml.style !== "plain" || control.test(value)) return null;
  // Promote the whole scalar, leaving the key, separators and inline comment untouched.
  const quote = text => text.replace(/["\\]/g, "\\$&");
  return { from: yaml.from, to: yaml.to, insert: '"' + quote(value) + '"',
    caret: yaml.from + 1 + quote(source.slice(yaml.from, from) + text).length };
}
