const editable = new Set(["title", "author", "abstract"]);
const control = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/;
// Plain spellings that YAML 1.1 or 1.2 readers turn into something other than text.
const resolved = /^(?:~|null|true|false|yes|no|on|off|y|n|=|[-+]?\.(?:inf|nan)|[-+.]?\d[\d_.,:e+\-tz ]*|[-+]?0[xob][\da-f_]+)$/i;

/** Whether native bytes are one literal value of this style, without other escapes. */
function literal(style, text) {
  if (control.test(text)) return false;
  if (style === "double") return /^(?:[^"\\]|\\["\\])*$/.test(text);
  if (style === "single") return /^(?:[^']|'')*$/.test(text);
  if (style === "block") return /^[^ ]/.test(text);
  // Edge spaces are separators that YAML drops; keeping them lets a word be typed after one.
  const value = text.replace(/^ +| +$/g, "");
  return value !== "" && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(value) && !/: |:$| #/.test(value) && !resolved.test(value);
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
/** Each editable line of one entry, or null when any part is not a proven literal. */
function values(source, entry) {
  const head = source.slice(entry.body, entry.headTo), lines = entry.lines.filter(line => line.text.trim());
  let found = null;
  if (!lines.length) found = [{ block: { from: entry.from, to: entry.headTo }, yaml: scalar(source, entry.body, entry.headTo) }];
  else if (/^ +[|>][-+]?(?: *| +#.*)$/.test(head)) {
    const indent = lines[0].text.search(/[^ ]/);
    if (entry.lines.some(line => line.text.trim() ? line.text.search(/[^ ]/) !== indent : line.text.length > indent)) return null;
    found = lines.map(line => ({ block: line, yaml: { from: line.from + indent, to: line.to, style: "block" } }));
  } else if (!head.trim()) {
    const indent = lines[0].text.indexOf("-");
    if (lines.some(line => !/^ *-(?= )/.test(line.text) || line.text.indexOf("-") !== indent)) return null;
    found = lines.map(line => ({ block: line, yaml: scalar(source, line.from + indent + 1, line.to) }));
  }
  return found?.every(({ yaml }) => yaml && literal(yaml.style, source.slice(yaml.from, yaml.to))) ? found : null;
}
/** A hidden quoted or flow value must close, or it could own the lines after it. */
function closed(value) {
  if (/^["']/.test(value)) return /^(?:"(?:[^"\\]|\\[^])*"|'(?:[^']|'')*')\s*(?:#.*)?$/.test(value);
  if (!/^[[{]/.test(value)) return true;
  const bare = value.replace(/"(?:[^"\\]|\\[^])*"|'[^']*'|\s#.*/g, "");
  return bare.replace(/[^[{]/g, "").length === bare.replace(/[^\]}]/g, "").length;
}

/**
 * Literal title, author and abstract lines in leading front matter whose
 * closing `---` starts at `close`. Null keeps the whole block one object.
 */
export function yamlFrontMatter(source, close) {
  const open = /^---[ \t]*\r?\n(?=\S)/.exec(source), entries = [], seen = new Set();
  if (!open) return null;
  let entry = null;
  for (let at = open[0].length; at < close;) {
    const newline = source.indexOf("\n", at);
    if (newline < 0 || newline >= close) return null;
    const to = newline > at && source[newline - 1] === "\r" ? newline - 1 : newline, text = source.slice(at, to);
    const key = /^([A-Za-z_][\w. -]*?) *:(?= |$)/.exec(text);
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
  const blocks = entries.filter(item => editable.has(item.key)).flatMap(item => {
    const found = values(source, item);
    if (!found) return [{ kind: "opaque", from: item.from, to: item.to, yaml: null, parts: [] }];
    const kind = item.key === "title" && item.to === item.headTo ? "heading" : "metadata";
    return found.map(({ block, yaml }) => ({ kind, from: block.from, to: block.to, yaml, parts: parts(source, yaml) }));
  });
  return blocks.some(block => block.yaml) ? blocks : null;
}

/** Spell typed text in the value's own style, or refuse if it would read back differently. */
export function encodeYamlEdit(source, { yaml }, from, to, text) {
  const insert = yaml.style === "double" ? text.replace(/["\\]/g, "\\$&") : yaml.style === "single" ? text.replace(/'/g, "''") : text;
  const value = source.slice(yaml.from, from) + insert + source.slice(to, yaml.to);
  if (literal(yaml.style, value)) return { from, to, insert, caret: from + insert.length };
  if (yaml.style !== "plain" || control.test(value)) return null;
  // Promote the whole scalar, leaving the key, separators and inline comment untouched.
  const quote = text => text.replace(/["\\]/g, "\\$&");
  return { from: yaml.from, to: yaml.to, insert: '"' + quote(value) + '"',
    caret: yaml.from + 1 + quote(source.slice(yaml.from, from) + text).length };
}
