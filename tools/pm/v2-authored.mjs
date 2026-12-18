// Which bytes of a native construct are authored text, judged without the V2 parser.
// An unknown construct is null, so new nested editing fails until its grammar is added here.
const closers = { "(": ")", "[": "]", "{": "}" };
const plain = { latex: /\\(?:text(?:backslash|asciitilde|asciicircum)\{\}|[^A-Za-z@([])/y, typst: /https?:\/\/[^\s[\]]*|\\[^]/y, markdown: /\\[^]/y };
const native = {
  latex: /%[^\n]*\n?|\$\$[^]*?\$\$|\$(?:\\[^]|[^$\\])*\$|\\\([^]*?\\\)|\\\[[^]*?\\\]/y,
  typst: /\/\/[^\n]*|\/\*[^]*?\*\/|(`{3,})[^]*?\1|`[^`]*`|\$(?:\\[^]|[^$\\])*\$|<[\p{L}\p{N}_][\w:.-]*>|@[\p{L}\p{N}_](?:[\w:.-]*\w)?(?:\[[^\]]*\])?/uy,
  markdown: /(`+)(?!`)[^]*?(?<!`)\1(?!`)|\$\$[^]*?\$\$|\$(?=\S)(?:\\[^]|[^$\\])*?(?<=\S)\$(?!\d)|\{\{<[^]*?>\}\}|!\[[^\]]*\]\([^()]*\)|\]\([^()\n]*\)|\^\[[^\]\n]*\]|\[\^[^\]\n]+\]|\[[^\]\n]*@[^\]\n]*\]|(?<![\w.])@[\w{][\w:.-]*\}?|\{[#.][^{}\n]*\}|<!--[^]*?-->|<\/?[A-Za-z][^<>\n]*>/y,
};
const frozen = { latex: /^(?:\$|\\[([]|\\begin\{(?:verbatim|Verbatim|lstlisting|minted)\*?\})/, typst: /^[$`]/, markdown: /^(?:[ \t>]*(?:`|~{3}|\$)|(?: {4}|\t))/ };
// Calls whose last content argument is printed where it stands.
const proseCalls = new Set(("align block box quote text pad move rotate scale skew underline overline strike highlight smallcaps emph strong upper lower place " +
  "rect ellipse circle square textbf textit textsc textrm textsf texttt textnormal textup textmd textsl enquote textsuperscript textsubscript href").split(" "));
const length = (pattern, text, at) => { pattern.lastIndex = at; return pattern.exec(text)?.[0].length ?? 0; };

function typstNext(text, at, code) {
  if (code ? closers[text[at]] : text[at] === "[") return typstGroup(text, at);
  if (!code && text[at] === "#") return typstCall(text, at).to;
  return at + (length(plain.typst, text, at) || length(native.typst, text, at) || code && length(/"(?:\\[^]|[^"\\])*"/y, text, at) || 1);
}
function typstGroup(text, from) {
  const shut = closers[text[from]], code = shut !== "]";
  for (let at = from + 1; at != null && at < text.length; at = typstNext(text, at, code)) {
    if (text[at] === shut) return at + 1;
    if (code && /[)\]}]/.test(text[at])) return null;
  }
  return null;
}
/** A `#` expression. Anything unclear, or a statement, owns the rest of the text. */
function typstCall(text, from) {
  const unclear = { to: text.length, name: null, groups: [] }, groups = [];
  if (length(/(?:let|set|show|if|for|while|import|include|return)(?![\w-])/y, text, from + 1)) return unclear;
  const start = from + 1 + length(/context\s+/y, text, from + 1);
  let at = start + length(/[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{N}_-]*)*/uy, text, start), name = text.slice(start, at);
  if (!name && text[at] !== "[" && text[at] !== "(") at = typstNext(text, at, true);
  for (let member; at != null && at < text.length;) {
    if (text[at] === "[" || text[at] === "(") {
      const to = typstGroup(text, at);
      if (to != null) groups.push({ from: at, to });
      at = to;
    } else if ((member = length(/\.[\p{L}_][\p{L}\p{N}_-]*/uy, text, at))) { name = null; at += member; }
    else break;
  }
  return at == null ? unclear : { to: Math.min(text.length, at + (text[at] === ";" ? 1 : 0)), name, groups, context: start > from + 1 };
}
function latexGroup(text, from) {
  const shut = closers[text[from]];
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    if (text[at] === "\\") at++;
    else if (text[at] === "%") at += length(/[^\n]*/y, text, at);
    else if (text[at] === text[from]) depth++;
    else if (text[at] === shut && --depth === 0) return at + 1;
  }
  return null;
}
function latexCall(text, from) {
  const head = length(/\\(?:[A-Za-z@]+\*?|[^])/y, text, from), groups = [];
  let to = from + head;
  while (text[to] === "{" || text[to] === "[") {
    const end = latexGroup(text, to);
    if (end == null) return { to: text.length, name: null, groups: [] };
    groups.push({ from: to, to: end }); to = end;
  }
  return { to, name: text.slice(from + 1, from + head).replace("*", ""), groups };
}

const tableGap = String.raw`(?:\s|%[^\n]*\n)*`, mathGroup = String.raw`\{(?:\\[^]|[^{}\\$%]|\{(?:\\[^]|[^{}\\$%]|\{(?:\\[^]|[^{}\\$%])*\})*\})*\}`;
const table = {
  gap: new RegExp(tableGap, "y"),
  // TeX looks past blanks and line ends for the star and the bracket.
  end: new RegExp(String.raw`\\\\(?:${tableGap}\*)?(?:${tableGap}\[[^\]]*\])?`, "y"),
  rule: new RegExp(String.raw`\\(?:(?:hline|end(?:firsthead|head|foot|lastfoot))(?![A-Za-z@])|(?:(?:top|mid|bottom)rule|addlinespace)(?![A-Za-z@])(?:${tableGap}\[[^\]]*\])?|cline\{[\d-]+\}|cmidrule(?:\[[^\]]*\])?(?:\([^()]*\))?\{[\d-]+\})`, "y"),
  // A bare "&" still ends the cell inside math, so only a braced one can match.
  math: new RegExp(String.raw`\$(?:\\[^\\]|${mathGroup}|[^$\\&{}%])+\$|\\\((?:\\[^\\)]|${mathGroup}|[^$\\&{}%])*\\\)`, "y"),
};
const definition = /\\(?:let|[gex]?def|(?:(?:re)?new|provide)command|(?:New|Renew|Provide|Declare)[A-Za-z]*Command|(?:re)?newenvironment|newcolumntype)\*?\s*\{?\s*(\\(?:[A-Za-z@]+|[^])|[A-Za-z]+\*?)/g;
/** The separator that ends a cell, or the brace that ends a group; null when a token is unproven. */
function latexCell(text, at, grouped = false) {
  while (at < text.length && !(grouped ? text[at] === "}" : text[at] === "&" || text.startsWith("\\\\", at))) {
    const size = length(plain.latex, text, at) || length(table.math, text, at) || length(/%[^\n]*\n|[^\\{}$%#^_]/y, text, at);
    if (size) { at += size; continue; }
    const call = text[at] === "{" ? { to: latexGroup(text, at), groups: [{ from: at, to: latexGroup(text, at) }] } : latexCall(text, at), body = call.groups.at(-1);
    if (text[body?.from] !== "{" || !/^(?:(?:eq|page|auto|[cC])?ref|cite[a-z]*|label|url)$/.test(call.name) &&
        !((text[at] === "{" || proseCalls.has(call.name)) && latexCell(text, body.from + 1, true) === body.to - 1)) return null;
    at = call.to;
  }
  return at < text.length || !grouped ? at : null;
}
/** Every cell of one literal table in source order, or null when its grouping cannot be proven. */
function latexTable(text, before) {
  const [begin, name] = /^\\begin\{(tabular[*xy]?|longtable)\}/.exec(text) ?? [], close = `\\end{${name}}`;
  if (!name || !text.endsWith(close)) return null;
  const body = text.slice(0, -close.length), cells = [];
  let at = begin.length;
  const skip = pattern => { const size = length(pattern, body, at); at += size; return size; };
  const argument = () => { skip(table.gap); const from = at; at = body[at] === "{" ? latexGroup(body, at) ?? at : at; return body.slice(from, at); };
  if (/[*xy]$/.test(name) && !argument()) return null;
  skip(table.gap); skip(/\[[a-z]*\]/y);
  // Column hooks may redefine \\, as \raggedright does without \arraybackslash, or make cells math.
  const columns = argument(), tokens = new Set(text.match(/\\(?:[A-Za-z@]+|[^])/g));
  if (!columns || /[<>]\s*\{/.test(columns.replace(/>\s*\{\s*\\(?:raggedright|raggedleft|centering)\s*\\arraybackslash\s*\}/g, ""))) return null;
  if (before.includes("\\catcode") || [...before.matchAll(definition)].some(([, own]) => tokens.has(own) || own === name || columns.includes(own))) return null;
  for (; at < body.length; skip(table.end)) {
    do skip(table.gap); while (skip(table.rule));
    if (at === body.length) break;
    if (body[at] === "[") return null;
    for (let more = true; more;) {
      skip(table.gap);
      const from = at, end = latexCell(body, at);
      if (end == null) return null;
      const to = from + body.slice(from, end).trimEnd().length;
      cells.push(body[from] === "{" && latexCell(body, from + 1, true) === to - 1 ? { from: from + 1, to: to - 1 } : { from, to });
      more = body[end] === "&"; at = end + (more ? 1 : 0);
    }
  }
  return cells;
}

/** Code, math, calls, references and comments inside authored text, as ordered ranges. */
function holes(text, format) {
  const found = [];
  for (let at = 0; at < text.length;) {
    const skip = length(plain[format], text, at);
    if (skip) { at += skip; continue; }
    let to = at + length(native[format], text, at);
    const call = to > at ? null : format === "typst" && text[at] === "#" ? typstCall(text, at) : format === "latex" && text[at] === "\\" ? latexCall(text, at) : null;
    const body = call?.groups.at(-1);
    if (call) to = call.to;
    if (body && !call.context && proseCalls.has(call.name) && text[body.from] === (format === "typst" ? "[" : "{")) {
      const inside = body.from + 1;
      found.push([at, inside], ...holes(text.slice(inside, body.to - 1), format).map(([a, b]) => [a + inside, b + inside]), [body.to - 1, to]);
    } else if (to > at) found.push([at, to]);
    at = Math.max(to, at + 1);
  }
  return found;
}
function prose(text, { from, to }, format) {
  const spans = [];
  let at = from;
  for (const [a, b] of holes(text.slice(from, to), format)) { if (from + a > at) spans.push({ from: at, to: from + a }); at = from + b; }
  if (at < to || from === to) spans.push({ from: at, to });
  return spans;
}
const inner = ({ from, to }) => ({ from: from + 1, to: to - 1 });

function typstArguments(text, { from, to }) {
  const parts = [];
  for (let at = from + 1, start = at; at < to;) {
    if (text[at] !== "," && at !== to - 1) { at = typstNext(text, at, true); continue; }
    const part = text.slice(start, at);
    if (part.trim()) parts.push({ from: start + part.length - part.trimStart().length, to: start + part.trimEnd().length });
    start = ++at;
  }
  return parts;
}
const typstCells = (text, groups) => groups.flatMap(group => (text[group.from] === "[" ? [group] : typstArguments(text, group)).flatMap(part => {
  if (text[part.from] === "[") return typstGroup(text, part.from) === part.to ? [inner(part)] : [];
  return /^(?:table|grid)\.(?:header|footer|cell)(?=[([])/.test(text.slice(part.from, part.to)) ? typstCells(text, typstCall(text, part.from - 1).groups) : [];
}));
function typstAuthored(text) {
  const call = typstCall(text, 0), { name, groups } = call, last = groups.at(-1);
  if (name == null || !/^\s*(?:<[^<>\s]+>)?$/.test(text.slice(call.to))) return null;
  const content = last && text[last.from] === "[" ? [inner(last)] : [];
  if (call.context) return name === "" && groups.length === 1 && content.length ? { category: "context", ranges: content } : null;
  if (name === "place") return { category: "place", ranges: content };
  if (name === "table" || name === "grid") return { category: "nested", ranges: typstCells(text, groups) };
  if (name !== "figure" || text[groups[0]?.from] !== "(") return null;
  return { category: "nested", ranges: typstArguments(text, groups[0]).flatMap(part => {
    const key = /^caption\s*:\s*/.exec(text.slice(part.from, part.to)), from = part.from + (key?.[0].length ?? 0);
    return key && /["[]/.test(text[from]) && typstNext(text, from, true) === part.to ? [{ ...inner({ from, to: part.to }), literal: text[from] === '"' }] : [];
  }) };
}
function cellCaptions(text) {
  const ranges = [], rows = []; let at = text.indexOf("\n") + 1;
  for (const line of text.slice(at).split("\n")) {
    const prefix = /^[ \t]*(?:#|%%|\/\/)\|/.exec(line);
    if (!prefix) break;
    rows.push({ text: line.slice(prefix[0].length).replace(/\r$/, ""), from: at + prefix[0].length });
    at += line.length + 1;
  }
  const quoted = (value, from) => {
    const match = /^(?:"((?:[^"\\]|\\["\\])*)"|'((?:[^']|'')*)')$/.exec(value);
    return match && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff]/.test(value) ? { from: from + 1, to: from + value.length - 1 } : null;
  };
  const plain = value => !/^[\s\-?:,[\]{}#&*!|>'"%@`]|: |:$| #|[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff]/.test(value) &&
    !/^(?:~|null|true|false|yes|no|on|off|y|n|=|[-+]?\.(?:inf|nan)|[-+.]?\d[\d_.,:e+\-tz ]*|[-+]?0[xob][\da-f_]+)$/i.test(value);
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index], head = /^ ((?:fig|tbl)-(?:cap|subcap)|lst-cap|title|code-summary):(?: +|$)/.exec(row.text);
    if (!head) continue;
    const start = head[0].length, value = row.text.slice(start).trimEnd(), first = quoted(value, row.from + start);
    if (first) { ranges.push(first); continue; }
    if (!/^(?:fig|tbl)-(?:cap|subcap)$/.test(head[1])) continue;
    if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1), found = []; let cursor = 0;
      for (const match of inner.matchAll(/ *('(?:[^']|'')*'|"(?:[^"\\]|\\["\\])*") *(,|$)/g)) {
        if (match.index !== cursor) break;
        found.push(quoted(match[1], row.from + start + 1 + match.index + match[0].indexOf(match[1])));
        cursor += match[0].length;
      }
      if (found.length && cursor === inner.length && !/, *$/.test(inner)) ranges.push(...found);
      continue;
    }
    if (value && !/^[|>][-+]?$/.test(value)) continue;
    const found = []; let valid = true;
    while (index + 1 < rows.length && /^ {3}/.test(rows[index + 1].text)) {
      const next = rows[++index], body = value ? /^ {3}(\S.*)$/.exec(next.text) : /^ {3}- +(.+?) *$/.exec(next.text);
      const span = body && (value ? !/[\x00-\x1f\x7f]/.test(body[1]) && { from: next.from + 3, to: next.from + next.text.length }
        : quoted(body[1], next.from + next.text.indexOf(body[1])) || plain(body[1]) && { from: next.from + next.text.indexOf(body[1]), to: next.from + next.text.trimEnd().length });
      if (!span) valid = false; else found.push(span);
    }
    if (valid) ranges.push(...found);
  }
  return ranges;
}

// Only a direct leading caption is proven; the remaining algorithm is code.
function algorithmCaption(text) {
  const opening = /^\\begin\{algorithm\*?\}\s*/.exec(text);
  if (!opening) return [];
  let at = opening[0].length;
  const optional = () => {
    if (text[at] !== "[") return true;
    const end = latexGroup(text, at); if (end == null) return false;
    at = end + (text.slice(end).match(/^\s*/)?.[0].length || 0); return true;
  };
  if (!optional()) return [];
  const caption = /^\\caption\*?\s*/.exec(text.slice(at));
  if (!caption) return [];
  at += caption[0].length;
  if (!optional() || text[at] !== "{") return [];
  const to = latexGroup(text, at);
  return to == null ? [] : [inner({ from: at, to })];
}

/** Authored spans of one complete construct, relative to its text; null when unknown. */
export function authored(text, language, before = "", after = "") {
  const format = language === "quarto" ? "markdown" : language;
  const known = ({ category = "nested", ranges }) => ({ category, spans: ranges.flatMap(range => range.literal ? [{ from: range.from, to: range.to }] : prose(text, range, format)) });
  if (format === "latex") {
    const verb = /^\\verb\*?([|!+/;:])((?:(?!\1)[^\r\n])+?)\1(?![^])/.exec(text);
    if (verb) return known({ ranges: [{ from: text.length - verb[2].length - 1, to: text.length - 1, literal: true }] });
  } else if (format === "markdown" || format === "typst") {
    const body = /^`([^`\r\n]+)`(?![^])/.exec(text)?.[1];
    const attribute = format === "markdown" && /^\{=/.test(after);
    const executable = language === "quarto" && /^\s*\{[\w.-]+\}(?:\s|$)/.test(body ?? "");
    if (body && !before.endsWith("`") && !after.startsWith("`") && !attribute && !executable)
      return known({ ranges: [{ from: 1, to: text.length - 1, literal: true }] });
  }
  if (/^https?:\/\/[^\s<>[\]"]+$/.test(text)) return { category: "bareUrl", spans: [{ from: 0, to: text.length }] };
  if (language === "quarto" && /^[ \t]*`{3,}[ \t]*\{[A-Za-z]/.test(text)) return known({ ranges: cellCaptions(text) });
  if (frozen[format].test(text)) return known({ ranges: [] });
  if (format === "typst") { const found = text[0] === "#" ? typstAuthored(text) : null; return found && known(found); }
  if (format === "latex") {
    const cells = latexTable(text, before);
    if (cells) return known({ ranges: cells });
    if (/^\\begin\{algorithm\*?\}/.test(text)) return known({ ranges: algorithmCaption(text) });
    if (!/^\\begin\{(?:figure|wrapfigure|SCfigure|sidewaysfigure|marginfigure)\*?\}/.test(text)) return null;
    return known({ ranges: [...text.matchAll(/%[^\n]*|\\[^A-Za-z@]|\\(?:sub)?caption\*?\s*(?:\[[^\]]*\]\s*)?(?=\{)/g)].flatMap(match => {
      const from = match.index + match[0].length, to = /^\\(?:sub)?caption/.test(match[0]) ? latexGroup(text, from) : null;
      return to == null ? [] : [inner({ from, to })];
    }) });
  }
  // Unstyled, complete inline notes only; nested brackets and emphasis are unproven.
  if (/^\^\[(?:\\[^]|[^\[\]\\\r\n*_])+\]$/.test(text))
    return known({ category: "footnote", ranges: [{ from: 2, to: text.length - 1 }] });
  const note = /^\[\^[^\]\n]+\]:[ \t]*/.exec(text);
  if (note) return known({ category: "footnote", ranges: [{ from: note[0].length, to: text.length }] });
  const label = /^!?\[((?:\\[^]|[^[\]\\]|\[(?:\\[^]|[^[\]\\])*\])*)\](?=[([])/.exec(text), from = text.indexOf("[") + 1;
  return label && known({ ranges: [{ from, to: from + label[1].length }] });
}

const overlap = (a, b) => a.from < b.to && a.to > b.from;
const within = (a, b) => b.from <= a.from && a.to <= b.to;
const unescaped = (text, format) => (format === "latex" ? /^\\([{}%#&_$])$/ : /^\\([!-/:-@[-`{-~])$/).exec(text)?.[1];
const flat = text => text.replace(/[\r\n]+/g, "");
const syntax = (text, { spans }) => spans.reduce((parts, span, index) => [...parts, text.slice(spans[index - 1]?.to ?? 0, span.from)], []).concat(text.slice(spans.at(-1).to)).join("\0");
export const probes = ["Plain", '"', "'", "[", "]", "{", "}", ")", "\\", "`", "$", "#x", "//", "&", "%", "a\nb"];

/** Insert each probe inside one field. Null when all are safe; a refused hostile text is safe. */
function probe({ source, format, target, edit, reparse }, field, span, known) {
  const url = known.category === "bareUrl", shown = field.value ?? field.text, body = url ? source.slice(target.from, target.to) : shown.trim();
  const lead = url ? target.from - field.from : body ? shown.indexOf(body) : 0, units = [...body];
  const at = field.value != null ? 0 : lead + units.slice(0, units.length >> 1).join("").length;
  const before = shown.slice(0, at), after = shown.slice(at);
  const failure = (text, output) => {
    const grown = output.length - source.length, to = span.to + grown;
    if (to < span.from || output.slice(0, span.from) !== source.slice(0, span.from) || output.slice(to) !== source.slice(span.to)) return "bytes outside the authored text changed";
    const edited = output.slice(target.from, target.to + grown), next = url ? known
      : authored(edited, format, output.slice(0, target.from), output.slice(target.to + grown));
    if (!url && (next?.category !== known.category || !next.spans.length || syntax(edited, next) !== syntax(source.slice(target.from, target.to), known))) return "surrounding syntax changed";
    const seen = flat(reparse(output).filter(next => next.from <= field.to + grown && next.to >= field.from).map(next => next.value ?? next.text).join(""));
    // A hostile character may become a protected object of its own, but may not take existing text with it.
    return seen.includes(flat(before + text + after)) || text !== "Plain" && seen.includes(flat(before + after)) ? null : "text is no longer editable";
  };
  const failures = [];
  for (const text of probes) {
    let reason = null;
    try {
      const output = edit(field, at, text);
      if (output == null && text === "Plain") return { status: "refused" };
      if (output != null) reason = failure(text, output);
    } catch (error) { reason = error.message || String(error); }
    if (reason) failures.push({ text, reason });
  }
  return failures.length ? { status: "unsafe", reason: failures[0].reason, failures } : null;
}

/** Status of one frozen object that V2 fields overlap; null when none does. */
export function classify(input) {
  const { source, format, target, fields, owners } = input, hit = fields.filter(field => overlap(field, target));
  if (!hit.length) return null;
  if (hit.some((field, index) => owners.some(owner => overlap(field, owner)) || hit.some((other, next) => next > index && overlap(field, other)))) return { status: "conflict" };
  const text = source.slice(target.from, target.to), [first] = hit;
  if (hit.length === 1 && first.from === target.from && first.to === target.to && first.value != null && first.value === unescaped(text, format)) return { status: "decoded" };
  const known = authored(text, format, source.slice(0, target.from), source.slice(target.to)), url = known?.category === "bareUrl";
  if (url ? hit.length > 1 || first.value != null || !within(target, first) : hit.some(field => !within(field, target))) return { status: "exposed" };
  if (!known) return { status: "unproven" };
  const spans = known.spans.map(span => ({ from: span.from + target.from, to: span.to + target.from }));
  const owned = hit.map(field => [field, url ? target : spans.find(span => within(field, span))]);
  if (owned.some(([, span]) => !span)) return { status: "exposed" };
  const results = owned.map(([field, span]) => probe(input, field, span, known)).filter(Boolean);
  return results.find(result => result.status === "unsafe") ?? results[0] ?? { status: known.category };
}
