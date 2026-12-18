import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { latexEnvironment } from "../prosemirror-shared/advanced.js";

function group(source, at) {
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  if (source[at] !== "{") return null;
  const end = balancedGroupEnd(source, at, "{", "}");
  return end == null ? null : { from: at, to: end, value: source.slice(at + 1, end - 1) };
}

function optional(source, at) {
  while (/[ \t]/.test(source[at] || "")) at++;
  if (source[at] !== "[") return { to: at };
  let depth = 0, escaped = false;
  for (let index = at; index < source.length; index++) {
    const char = source[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === "[") depth++;
    else if (char === "]" && --depth === 0) return { from: at, to: index + 1, value: source.slice(at + 1, index) };
  }
  return null;
}

function validWidth(value) {
  return /^(?:(?:\d+(?:\.\d+)?|\.\d+)(?:\\(?:linewidth|textwidth|columnwidth|hsize)|(?:pt|mm|cm|in|em|ex))|\\(?:linewidth|textwidth|columnwidth|hsize))$/.test(value.trim());
}

function tableSpacingSettings(prefix) {
  let at = 0, count = 0;
  const settings = {};
  while (at < prefix.length) {
    while (/[ \t\r\n]/.test(prefix[at] || "")) at++;
    if (at >= prefix.length) break;
    const command = /^\\(renewcommand|setlength)\b[ \t]*/.exec(prefix.slice(at));
    if (!command) return null;
    at += command[0].length;
    const name = group(prefix, at);
    if (!name) return null;
    at = name.to;
    const value = group(prefix, at);
    if (!value) return null;
    at = value.to;
    const key = name.value.trim(), raw = value.value.trim();
    if (command[1] === "renewcommand" && key === "\\arraystretch" && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) {
      const number = Number(raw);
      if (number <= 0 || number > 5) return null;
      settings.latexArrayStretch = raw;
    } else if (command[1] === "setlength" && key === "\\tabcolsep" && /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex)$/.test(raw)) {
      settings.latexTabColSep = raw;
    } else return null;
    count++;
  }
  return count ? settings : null;
}

/** Count supported LaTeX columns without changing the native column specification. */
export function parseLatexColumnSpec(spec) {
  if (typeof spec !== "string" || !spec) return null;
  const parse = (value, depth = 0) => {
    if (depth > 8) return false;
    const alignments = [];
    for (let at = 0; at < value.length;) {
      if (/[ \t\r\n]/.test(value[at])) { at++; continue; }
      const char = value[at];
      if (char === "|" || char === ":") { at++; continue; }
      if (char === "@" || char === "!") {
        if (value[at + 1] !== "{") return false;
        const end = balancedGroupEnd(value, at + 1, "{", "}");
        if (end == null) return false;
        at = end;
        continue;
      }
      if (char === ">" || char === "<") {
        if (value[at + 1] !== "{") return false;
        const end = balancedGroupEnd(value, at + 1, "{", "}");
        if (end == null) return false;
        at = end;
        continue;
      }
      if (char === "*") {
        const count = group(value, at + 1);
        if (!count || !/^\d+$/.test(count.value.trim())) return false;
        const repeated = group(value, count.to);
        if (!repeated) return false;
        const n = Number(count.value.trim());
        if (n < 1 || n > 64) return false;
        const pattern = parse(repeated.value, depth + 1);
        if (!pattern?.length || alignments.length + pattern.length * n > 128) return false;
        for (let i = 0; i < n; i++) alignments.push(...pattern);
        at = repeated.to;
        continue;
      }
      if ("lcr".includes(char)) {
        alignments.push(({ l: "left", c: "center", r: "right" })[char]);
        at++;
        continue;
      }
      if ("pmb".includes(char) && value[at + 1] === "{") {
        const width = group(value, at + 1);
        if (!width || !validWidth(width.value)) return false;
        alignments.push("left");
        at = width.to;
        continue;
      }
      if (char === "X") { alignments.push("left"); at++; continue; }
      if (char === "S") {
        at++;
        if (value[at] === "[") {
          const end = optional(value, at);
          if (!end || end.to <= at) return false;
          at = end.to;
        }
        alignments.push("right");
        continue;
      }
      if (char === "D") {
        at++;
        for (let n = 0; n < 3; n++) {
          const argument = group(value, at);
          if (!argument) return false;
          at = argument.to;
        }
        alignments.push("right");
        continue;
      }
      return false;
    }
    return alignments;
  };
  const alignments = parse(spec);
  return alignments?.length ? alignments : null;
}

function tableEnvironment(source, start, limit) {
  const begin = /^\\begin\{(tabularx?|tabular\*|longtable|tblr)\}/.exec(source.slice(start, limit));
  if (!begin) return null;
  const environment = begin[1];
  const openEnd = start + begin[0].length;
  const placement = optional(source, openEnd);
  if (!placement) return null;
  let at = placement.to;
  if (environment === "tabularx" || environment === "tabular*") {
    const width = group(source, at);
    if (!width || !validWidth(width.value)) return null;
    at = width.to;
  }
  const columns = group(source, at);
  let columnSpec = columns?.value;
  if (environment === "tblr") {
    const options = /^\s*colspec\s*=\s*\{([lcrQ\[\]\s]+)\}\s*(?:,\s*hline\s*\{\s*(?:1|Z|1\s*,\s*Z)\s*\}\s*=\s*\{\s*((?:\d{1,2}(?:\.\d+)?|\.\d+))\s*(pt|mm|cm|in|em|ex)\s*\}\s*)?$/.exec(columnSpec || "");
    if (!options || options[2] && Number(options[2]) > 10) return null;
    columnSpec = options[1].replace(/Q\[([lcr])\]/g, "$1");
    if (!/^[lcr\s]+$/.test(columnSpec)) return null;
  }
  const columnAlignments = columns && parseLatexColumnSpec(columnSpec);
  if (!columns || !columnAlignments) return null;
  const range = latexEnvironment(source, start);
  if (!range || range.environment !== environment || range.end > limit) return null;
  if (environment === "tblr") {
    const body = source.slice(columns.to, range.closeStart);
    // Only literal row styling and explicit horizontal spans are vetted. Computed rules
    // retain the native source representation.
    if (/\\(?:SetColumn|SetCell(?!\[c=[1-9]\d*\]\{[lcr]\})|SetHline|SetVline)\b/.test(body) ||
        /\\SetRow\b/.test(body.replace(/\\SetRow\{font=\\bfseries\}/g, ""))) return null;
  }
  return { environment, start, openEnd: columns.to, bodyStart: columns.to, closeStart: range.closeStart, end: range.end, columnSpec: columns.value, columnAlignments, columnCount: columnAlignments.length };
}

/** Find a supported tabular or resizebox-wrapped table, retaining all wrapper bytes. */
export function parseLatexTableStructure(source) {
  if (typeof source !== "string") return null;
  const leading = source.match(/^\s*/)?.[0].length || 0;
  let tableLimit = source.length, wrapper = null, tableSearch = leading, groupSettings = false, spacing = {};
  if (/^\\resizebox\b/.test(source.slice(leading))) {
    let at = leading + "\\resizebox".length;
    const width = group(source, at); if (!width) return null;
    const height = group(source, width.to); if (!height) return null;
    const body = group(source, height.to); if (!body) return null;
    if (source.slice(body.to).trim()) return null;
    if (!validWidth(width.value) || !(height.value.trim() === "!" || validWidth(height.value))) return null;
    tableLimit = body.to - 1;
    wrapper = { from: leading, to: body.to };
    tableSearch = body.from + 1;
  } else if (source[leading] === "{") {
    const outer = group(source, leading);
    if (!outer || source.slice(outer.to).trim()) return null;
    wrapper = { from: leading, to: outer.to };
    tableLimit = outer.to - 1;
    tableSearch = outer.from + 1;
    groupSettings = true;
  }
  const search = /\\begin\{(?:tabularx?|tabular\*|longtable|tblr)\}/g;
  search.lastIndex = tableSearch;
  const match = search.exec(source);
  if (!match || match.index >= tableLimit) return null;
  const beforeTable = source.slice(tableSearch, match.index);
  if (groupSettings) {
    spacing = tableSpacingSettings(beforeTable);
    if (!spacing) return null;
  } else if (beforeTable.replace(/%[^\r\n]*/g, "").trim()) return null;
  const table = tableEnvironment(source, match.index, tableLimit);
  if (!table) return null;
  const after = source.slice(table.end, tableLimit).replace(/%[^\r\n]*/g, "");
  if (after.trim()) return null;
  if (!wrapper && source.slice(table.end).trim()) return null;
  return { ...table, wrapper, spacing, sourceStart: leading, sourceEnd: wrapper?.to ?? table.end };
}
