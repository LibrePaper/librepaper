import { literalInclude } from "./includes.js";
import { columns } from "./indentation.js";
import { typstLinkEnd, typstPlainUnderscore } from "./typst-links.js";
import { styleMark, scriptMark } from "../prosemirror-shared/styles.js";
import { latexTableRows } from "./latex-table.js";
import { captionObject, latexAlgorithmFloat, latexFigureCaption, latexResizedTable, latexTableFloat, latexThreepartFloat } from "./latex-figure.js";
import { TooDeep, typstTableAt } from "./typsttable.js";
import { typstStringRuns } from "./typst-string.js";
import { captionEscape, cellCaptions } from "./cells.js";
import { yamlFrontMatter } from "./yaml.js";
import { commentedGroupEnd, latexDeclaration, latexOpaqueEnd, latexTextArgument, latexInlineStart, latexFrontBlock, latexHeadingStart, latexLiteralBody, shadowed } from "./latex.js";
import { bracketEnd, markdownCodeEnd, quartoInlineExpression, markdownMathEnd, markdownInlineAt, markdownBlockAt, markdownTableDivider, markdownWordBeforeAt } from "./markdown-native.js";
import { groupEnd as typstGroupEnd, typstTokenAt, typstTextBlockAt } from "./typst.js";
import { escapeAt } from "../prosemirror-shared/escapes.js";
import { fixedTableAt } from "./fixed.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { environmentAt, markdownBody, inlineCodeEnd, listItems, proseChildren, proseEnvironments } from "./latexenv.js";
import { projectComments } from "../prosemirror-shared/comments.js";
import { supportsFormat } from "../prosemirror-shared/formats.js";
import { orgBlocks } from "./org.js";

const groups = { "{": "}", "[": "]", "(": ")" };

// Ordered, disjoint comment intervals: seek the first overlap, not every prior span.
export function commentIndex(spans, from, to) {
  let low = 0, high = spans.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (spans[middle].to <= from) low = middle + 1;
    else high = middle;
  }
  return from < to && spans[low]?.from < to ? low : spans.length;
}

/** Native-only projection. Every field is an exact, undecoded source slice. */
export function parseDocument(source, format, { caret = -1 } = {}) {
  if (typeof source !== "string" || !supportsFormat(format)) throw new TypeError("Unsupported native document");
  const possibleComment = format !== "org" && (format === "latex" ? source.includes("%") || source.includes("\\iffalse")
    : format === "typst" ? source.includes("//") || source.includes("/*") : source.includes("<!--"));
  const commentSpans = possibleComment ? projectComments(source, format).spans : [];
  const fields = [], comments = new Map(commentSpans.map(span => [span.from, span.to]));
  const macros = new Map(), markdown = format === "markdown" || format === "quarto";
  const commentAt = (from, to) => commentIndex(commentSpans, from, to);
  const textGroupEnd = at => markedGroupEnd(at, source.length);
  if (format === "latex") for (const match of source.matchAll(/\\(?:newcommand|renewcommand|providecommand|(?:New|Renew|Provide)DocumentCommand)(?![A-Za-z@])/g)) {
    if (commentAt(match.index, match.index + 1) < commentSpans.length) continue;
    const declaration = latexDeclaration(source, match.index);
    if (declaration) macros.set(declaration.name, declaration.arity);
  }

  const environments = format === "latex" ? proseEnvironments(source, comments) : null;
  function embedded(body) {
    const inner = parseDocument(source.slice(body.from, body.to), "markdown"), lifted = new WeakMap();
    const lift = value => {
      if (!value || typeof value !== "object") return value;
      if (lifted.has(value)) return lifted.get(value);
      const copy = Array.isArray(value) ? [] : {};
      lifted.set(value, copy);
      for (const [key, item] of Object.entries(value)) copy[key] =
        /^(?:from|to|bodyFrom|bodyTo|textFrom|textTo|headTo|boxAt)$/.test(key) && Number.isInteger(item) ? item + body.from : lift(item);
      return copy;
    };
    for (const field of inner.fields) {
      const copy = lift(field);
      copy.id = `f${fields.length}`;
      copy.codec = "embedded";
      Object.defineProperty(copy, "source", { value: source });
      Object.defineProperty(copy, "region", { value: { snapshot: inner, from: body.from, id: field.id } });
      fields.push(copy);
    }
    return lift(inner.blocks);
  }
  const customTables = format === "latex" && /\\(?:(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment)\*?\s*\{(?:table|tabular[xy]?|threeparttable|tablenotes)\*?\}/.test(source);
  const opaque = (from, to) => {
    let text = "", cursor = from;
    for (let index = commentAt(from, to); index < commentSpans.length && commentSpans[index].from < to; index++) {
      const { from: start, to: end } = commentSpans[index];
      text += source.slice(cursor, Math.max(cursor, start)); cursor = Math.max(cursor, Math.min(to, end));
    }
    return { kind: "opaque", from, to, text: text + source.slice(cursor, to) };
  };
  let captionQuote = ""; // Set only while projecting a quoted cell caption.
  let protectedInlineTo = 0;
  const endGroup = at => markdown && source[at] === "[" ? bracketEnd(source, at) : format === "typst" && source[at] === "[" ? typstGroupEnd(source, at, source.length, comments) : groups[source[at]] ? balancedGroupEnd(source, at, source[at], groups[source[at]]) : null;
  const linkEnd = (at, limit) => format === "typst" ? typstLinkEnd(source, at, limit) : null;
  const trim = (from, to) => {
    while (from < to && /\s/.test(source[from])) from++;
    while (to > from && /\s/.test(source[to - 1])) to--;
    return [from, to];
  };
  function markedGroupEnd(from, limit) {
    return commentedGroupEnd(source, from, limit, comments, source[from], groups[source[from]]);
  }
  function closingMarker(from, to, token, kind) {
    let escapedEnd = -1;
    for (let at = from; at < to; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      const link = linkEnd(at, to);
      if (link) { at = link - 1; continue; }
      const escaped = captionQuote && captionEscape(source, at, captionQuote);
      if (escaped) { escapedEnd = escaped.to; at = escaped.to - 1; continue; }
      if (source[at] === "\\") { escapedEnd = at + 2; at++; continue; }
      if (source[at] === "`" || source[at] === "$") {
        const math = markdown && source[at] === "$", end = math ? markdownMathEnd(source, at, to, captionQuote, kind) : source.indexOf(source[at], at + 1) + 1;
        if (math && end == null) continue;
        if (!end || end > to) return -1;
        at = end - 1; continue;
      }
      if (source.startsWith(token, at) && (source[at - 1] !== token[0] || escapedEnd === at) && source[at + token.length] !== token[0] &&
          !(token === "_" && (format === "typst" ? typstPlainUnderscore(source, at) : /[\p{L}\p{N}]/u.test(source[at + token.length] || "")))) return at;
    }
    return -1;
  }
  function mathEnd(from, to, token) {
    for (let at = from; at < to; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      if (source.startsWith(token, at)) return at + token.length;
      if (source[at] === "\\") at++;
    }
    return null;
  }
  function inlineMathEnd(from, to, token, kind) {
    const close = mathEnd(from, to, token);
    if (close != null || kind !== "prose") return close;
    // Only plain continuation lines may extend a line-local prose formula.
    let scan = to;
    while (scan < source.length) {
      const newline = source.indexOf("\n", scan);
      if (newline < 0 || source.slice(scan, newline).trim()) return null;
      const next = source.indexOf("\n", newline + 1), end = next < 0 ? source.length : next;
      const line = source.slice(newline + 1, end).trim();
      if (!line || /[%&{}]/.test(line) || /\\(?![)\]])/.test(line)) return null;
      const close = mathEnd(newline + 1, end, token);
      if (close != null) return close;
      scan = end;
    }
    return null;
  }
  function inline(from, to, kind, marks = [], marker, extents = [], inYaml = false) {
    const result = [];
    const literal = (start, end, empty = false, value = null, ownership = {}) => {
      if (start === end && !empty) return;
      const field = { id: `f${fields.length}`, from: start, to: end, text: source.slice(start, end), marks, extents, kind,
        ...(marker ? { marker } : {}), ...(value != null ? { value } : {}), ...ownership };
      Object.defineProperty(field, "source", { value: source });
      fields.push(field);
      result.push(field);
    };
    let at = from, plain = from;
    let closers; // Typst: the `]` that close brackets read as text.
    const specials = "$`\\" + (format === "latex" ? "{}%&#^~" : format === "typst" ? "#@[]{}" : "[]<>@{}");
    const emit = token => {
      literal(plain, at);
      if (token.value != null || token.kind === "literal") literal(at, token.to, false, token.value);
      else if (token.code) {
        const { bodyFrom, bodyTo } = token;
        const owned = {
          codec: "inline-code",
          marks: [...marks, "code"],
          extents: [...extents, { from: at, to: token.to, bodyFrom, bodyTo, code: token.code }],
        };
        let start = bodyFrom;
        if (token.code === "texttt") for (let cursor = start; cursor < bodyTo; cursor++) {
          const escaped = escapeAt(source, cursor, "latex");
          if (!escaped) continue;
          literal(start, cursor, false, null, owned);
          literal(cursor, escaped.to, false, escaped.value, owned);
          start = escaped.to;
          cursor = start - 1;
        }
        literal(start, bodyTo, bodyFrom === bodyTo, null, owned);
      }
      else if (token.combinedEmphasis) {
        const { bodyFrom, bodyTo } = token;
        const emphasis = { mark: "em", from: at, to: token.to, bodyFrom: at + 1, bodyTo: token.to - 1 };
        const strong = { mark: "strong", from: at + 1, to: token.to - 1, bodyFrom, bodyTo };
        const nextMarks = [...new Set([...marks, "em", "strong"])];
        for (const child of inline(bodyFrom, bodyTo, kind, nextMarks, marker, [...extents, emphasis, strong], inYaml)) result.push(child);
      }
      else if (token.bodyFrom != null) {
        const mark = token.mark;
        const nextMarks = mark && !marks.includes(mark) ? [...marks, mark] : marks;
        const link = token.image === false;
        const extent = { ...(mark ? { mark } : link ? { link } : token.note ? { note: true } : {}), from: at, to: token.to, bodyFrom: token.bodyFrom, bodyTo: token.bodyTo };
        // A link inside a link label is part of the outer one.
        const nextExtents = link && extents.some(outer => outer.link) ? extents : [...extents, extent];
        for (const child of inline(token.bodyFrom, token.bodyTo, kind, nextMarks, marker, nextExtents, inYaml)) result.push(child);
      } else if (!token.hidden && token.kind !== "hidden") {
        const node = opaque(at, token.to);
        if (extents.length) node.extents = extents;
        if (token.contentTo < token.to) node.text = opaque(at, token.contentTo).text;
        result.push(node);
      }
      at = plain = token.to;
    };
    function rawCode(end, bodyFrom, bodyTo, code) {
      return end <= to && bodyFrom < bodyTo && !/[\r\n]/.test(source.slice(bodyFrom, bodyTo))
        ? { to: end, bodyFrom, bodyTo, code } : { to: Math.min(to, end) };
    }
    /** @returns {any} */
    function scan() {
      if (at < protectedInlineTo) return { to: Math.min(to, protectedInlineTo) };
      const char = source[at], comment = comments.get(at);
      if (comment != null) return { to: Math.min(to, comment), hidden: true };
      if (markdown && char === "`") {
        const end = markdownCodeEnd(source, at, to, kind);
        if (end != null) {
          protectedInlineTo = end;
          const body = source.slice(at + 1, end - 1);
          return !inYaml && !captionQuote && !source.startsWith("{=", end) && source[at + 1] !== "`" && body.trimStart() === body &&
            (format !== "quarto" || !quartoInlineExpression(body))
            ? rawCode(end, at + 1, end - 1, "ticks") : { to: Math.min(to, end) };
        }
      }
      if (format === "typst" && char === "`" && source[at + 1] !== "`") {
        const close = source.indexOf("`", at + 1);
        if (close >= 0 && close < to) {
          const body = source.slice(at + 1, close);
          if (body.trimStart() === body && source[close + 1] !== "`") return rawCode(close + 1, at + 1, close, "ticks");
        }
      }
      if (markdown && char === "$") {
        const end = markdownMathEnd(source, at, to, captionQuote, kind);
        if (end != null) { protectedInlineTo = end; return { to: Math.min(to, end) }; }
        const expression = source[at + 1] === "{" ? endGroup(at + 1) : null; // `${...}` in Observable text.
        return expression != null && expression <= to ? { to: expression } : null;
      }
      if (format === "latex" && char === "\\" && (source[at + 1] === "(" || source[at + 1] === "[")) {
        const end = inlineMathEnd(at + 2, to, source[at + 1] === "[" ? "\\]" : "\\)", kind);
        if (end != null) { protectedInlineTo = end; return { to: Math.min(to, end) }; }
      }
      if (format === "typst" && ("$<#@-.~\\:\n".includes(char) || at === 0 || source[at - 1] === "\n") &&
          !/^#(?:strong|emph|super|sub)\[/.test(source.slice(at, at + 8))) {
        const token = typstTokenAt(source, at, to, comments);
        if (token) return token;
      }
      if (markdown && char === "\\" && source[at + 1] === " " && marks.some(scriptMark)) return { to: at + 2, value: " " };
      if (captionQuote || char === "\\") {
        const escaped = captionQuote ? captionEscape(source, at, captionQuote) : escapeAt(source, at, format);
        if (escaped && escaped.to <= to) return escaped;
      }
      if (markdown && char === "@" && markdownWordBeforeAt(source, at)) return null;
      if (markdown && "![]^(@{`&-_~=*<".includes(char)) {
        const native = markdownInlineAt(source, at, to);
        if (native) return native;
      }
      if (format === "latex" && char === "\\") {
        const verb = /^\\verb\*?([^\sA-Za-z@*{[])/.exec(source.slice(at, to));
        if (verb && !shadowed(source, "\\verb", macros)) {
          const bodyFrom = at + verb[0].length;
          const end = latexOpaqueEnd(source, at, to, macros);
          if (end != null) return rawCode(end, bodyFrom, end - 1, "verb");
        }
        const code = source.startsWith("\\mintinline", at) && inlineCodeEnd(source, at, to);
        if (code) return { to: code };
        const argument = latexTextArgument(source, at, to, macros, textGroupEnd);
        if (argument && source.startsWith("\\texttt{", at)) {
          if (latexLiteralBody(source, argument.bodyFrom, argument.bodyTo, "\r\n")) return { ...argument, code: "texttt" };
          return { to: argument.to };
        }
        if (argument) return { ...argument, hidden: argument.bodyFrom == null };
      }
      if (format === "typst" && (char === "[" || char === "]")) {
        // Balanced brackets are text. Only a bracket that closes one stays an object, and `[a](b)` stays one.
        if (closers?.delete(at)) return null;
        const end = char === "[" ? endGroup(at) : null;
        if (end != null && end <= to && source[end] !== "(") { (closers ??= new Set()).add(end - 1); return null; }
      }
      const command = format === "typst" && char === "#" ? /^#(strong|emph|super|sub)\[/.exec(source.slice(at, to)) : null;
      let delimiter = format === "latex" ? null : char === "*" && markdown && source[at + 1] === "*" ? "**"
        : char === "*" || char === "_" ? char : null;
      if (delimiter && (source[at - 1] === delimiter[0] || source[at + delimiter.length] === delimiter[0] ||
          /\s/.test(source[at + delimiter.length] || " ") || delimiter === "_" &&
          (format === "typst" ? typstPlainUnderscore(source, at) : /[\p{L}\p{N}]/u.test(source[at - 1] || "")))) delimiter = null;
      const open = command ? at + command[0].length - 1 : null;
      const close = command ? typstGroupEnd(source, open, to, comments) : delimiter ? closingMarker(at + delimiter.length, to, delimiter, kind) : -1;
      if (command && close != null && close <= to || delimiter && close > at + delimiter.length && close < to && !/\s/.test(source[close - 1])) {
        return { to: command ? close : close + delimiter.length, bodyFrom: command ? open + 1 : at + delimiter.length,
          bodyTo: command ? close - 1 : close, mark: styleMark(format, command ? "#" + command[1] + "[" : delimiter) };
      }
      if (format === "latex" && "\\`'-".includes(char)) {
        const end = latexOpaqueEnd(source, at, to, macros);
        if (end != null && end > at && end <= to && commentAt(at, end) === commentSpans.length) return { to: end };
      }
      if (!specials.includes(char) && !delimiter) return null;
      let end = at + 1;
      if (char === "$" || char === "`") {
        const token = source.startsWith("$$", at) ? "$$" : char;
        if (format === "latex" && token.startsWith("$")) {
          const close = inlineMathEnd(at + token.length, to, token, kind);
          if (close != null) protectedInlineTo = close;
          end = Math.min(to, close ?? to);
        }
        else { const found = source.indexOf(token, at + token.length); end = found >= 0 && found < to ? found + token.length : to; }
      } else if (char === "\\" || char === "#" || char === "@") {
        const name = /^(?:\\[A-Za-z@]+|#[A-Za-z_][\w.-]*|@[\w:.-]+)/.exec(source.slice(at, to));
        end = name ? at + name[0].length : Math.min(to, at + 2);
        const command = format === "latex" && char === "\\" && name;
        if (command && source[end] === "*") end++;
        while (groups[source[end]]) {
          const argument = command && (source[end] === "{" || source[end] === "[");
          const groupEnd = argument ? textGroupEnd(end) : endGroup(end);
          if (groupEnd == null || groupEnd > to) {
            if (argument) {
              const literal = groupEnd && latexTextArgument(source, at, groupEnd, macros, textGroupEnd);
              if (!literal || literal.bodyFrom > to) protectedInlineTo = groupEnd ?? source.length;
            }
            end = to; break;
          }
          end = groupEnd;
        }
      } else if (groups[char]) {
        end = Math.min(to, endGroup(at) ?? to);
        if (char === "[" && source[end] === "(") end = Math.min(to, endGroup(end) ?? to);
      }
      return { to: end };
    }
    while (at < to) {
      if (format !== "typst" && !captionQuote && at >= protectedInlineTo) {
        const limit = Math.min(to, commentSpans[commentAt(at, to)]?.from ?? to), start = at;
        while (at < limit) {
          const code = source.charCodeAt(at);
          if (code === 32 || code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122) at++;
          else break;
        }
        if (at > start) continue;
      }
      const link = linkEnd(at, to);
      if (link) { at = link; continue; }
      const token = scan();
      if (token) emit(token);
      else at++;
    }
    literal(plain, to, from === to);
    return result;
  }
  function scalarInline(parts, extra) {
    return parts.map(part => {
      const field = { id: `f${fields.length}`, ...part, text: source.slice(part.from, part.to), marks: [], extents: [], ...extra };
      Object.defineProperty(field, "source", { value: source });
      fields.push(field);
      return field;
    });
  }
  function yamlInline({ parts, yaml }) {
    return parts.flatMap(part => {
      if (part.value != null) return scalarInline([part], { kind: "cell", yaml });
      const content = inline(part.from, part.to, "cell", [], undefined, [], true);
      for (const field of content) if (field.id) field.yaml = yaml;
      return content;
    });
  }
  function prose(from, to, kind = "prose", extra = {}) {
    let start = from;
    while (format === "latex" && start < to && /[\r\n]/.test(source[start])) start++;
    let end = Math.max(start, to - (/\r?\n$/.exec(source.slice(start, to))?.[0].length || 0));
    if ((format === "markdown" || format === "quarto") && source[to - 1] === "\n") end -= / {2,}$/.exec(source.slice(start, end))?.[0].length || 0;
    return { kind, from, to, ...extra, inline: inline(start, end, kind, [], extra.marker) };
  }
  // Keep authored padding hidden, except for the whitespace just typed up to the native caret.
  function caretPaddingEnd(end, limit = source.length) {
    if (caret > limit) return end;
    let textTo = end;
    while (textTo < caret && (source[textTo] === " " || source[textTo] === "\t")) textTo++;
    return textTo === caret ? textTo : end;
  }
  function pipeCell(from, to, header) {
    const [start, end] = trim(from, to);
    const textTo = caretPaddingEnd(end);
    return { kind: "cell", header, from, to: Math.max(to, textTo), inline: inline(start, textTo, "cell") };
  }
  function split(from, to, token) {
    const parts = []; let start = from;
    for (let at = from; at < to; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      // Only braces group in a LaTeX table: "[" and "(" are ordinary characters of a cell.
      if (groups[source[at]] && (format !== "latex" || source[at] === "{")) { const end = format === "latex" ? textGroupEnd(at) : endGroup(at); if (end == null || end > to) return null; at = end - 1; }
      else if (source.startsWith(token, at)) { parts.push([start, at]); at += token.length - 1; start = at + 1; }
      else if (source[at] === "\\") at++;
    }
    parts.push([start, to]);
    return parts;
  }
  /** One line, or the lines of a \makecell with the separators between them as objects. */
  function latexCell({ lines, extents }) {
    return lines.flatMap((line, index) => {
      const content = inline(line.from, line.to, "cell", [], undefined, extents), first = content[0];
      if (line.bracket && first?.id && first.from === line.from) first.bracket = line.bracket;
      return index ? [{ ...opaque(...trim(line.after, line.from)), extents }, ...content] : content;
    });
  }
  const latexRows = env => latexTableRows(source, env, { split, endGroup: textGroupEnd, comments, macros, caretPaddingEnd });
  const latexTable = (from, to, rows) => ({ kind: "table", from, to, children: rows.map(row =>
    ({ kind: "row", from: row[0].from, to: row.at(-1).to, children: row.map(cell => ({ kind: "cell", from: cell.from, to: cell.to, ...(cell.colspan ? { colspan: cell.colspan } : {}),
      inline: latexCell(cell) })) })) });
  const resizedAt = (at, limit) => customTables || macros.has("\\resizebox") ? null : latexResizedTable(source, at, limit, comments, latexRows);
  /** A table float whose editable parts are its caption, cells and notes, or one protected object. */
  const floatBlock = (at, env, parts) => {
    const mark = fields.length;
    const children = parts?.map(part => part.rows ? latexTable(part.from, part.to, part.rows)
      : part.opaque ? opaque(part.from, part.to) : part.items ? listItems(source, part.from, part.to, environments, prose, "reference") : { ...prose(part.from, part.to), caption: true });
    if (children && !children.includes(null)) return { kind: "container", role: "table-float", from: at, to: env.end, children: children.flat() };
    fields.length = mark;
    return opaque(at, env.end);
  };
  function protectedEnd(from, lineEnd, limit) {
    const stack = []; let quoted = false;
    for (let at = from; at < limit; at++) {
      if (comments.has(at) && !quoted) {
        const end = Math.min(limit, comments.get(at));
        if (!stack.length && source.slice(at, end).includes("\n")) return end;
        at = end - 1; continue;
      }
      const char = source[at];
      if (char === "\\") { at++; continue; }
      if (format === "typst" && char === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      const body = format === "typst" && char === "[" ? typstGroupEnd(source, at, limit, comments) : null;
      if (body != null) { at = body - 1; continue; }
      if (groups[char]) stack.push(groups[char]);
      else if (/[})\]]/.test(char) && (stack.length ? stack.pop() !== char : format !== "markdown" && format !== "quarto")) return limit;
      if (char === "\n" && !stack.length) return at + 1;
    }
    return limit;
  }
  /** Text column of the innermost list item that the line at `start` is indented into, or 0. */
  function itemColumn(result, start) {
    const lineStart = at => source.lastIndexOf("\n", at - 1) + 1;
    const indent = columns(source.slice(lineStart(start), start));
    for (let index = result.length - 1; indent && index >= 0; index--) {
      const { kind, marker, from, to } = result[index];
      if (kind === "item" && marker) {
        // Typst items own every line indented past the marker, Markdown ones start at their text.
        const column = columns(source.slice(from, source.indexOf(marker, from) + (format === "typst" ? 1 : marker.length)));
        if (column <= indent) return column;
      }
      if (from < to && !/[ \t]/.test(source[lineStart(from)])) return 0;
    }
    return 0;
  }
  /**
   * End of the line closing the fence whose first line ends at `opened`. Without one, the end of the
   * list item (`column`) or quote (`depth` markers) holding the fence; both are 0 at top level.
   */
  function fenceEnd(opened, to, run, column, deepest, depth = 0) {
    const typst = format === "typst";
    const close = new RegExp(`^${run[0]}{${run.length},}[ \\t]*${typst ? "(?:<[^<>\\s]+>[ \\t]*)?" : ""}$`);
    const quote = depth ? new RegExp(`^[ \\t]*>(?: {0,3}>){${depth - 1}}[ \\t]?`) : null;
    let inside = opened, contained = true;
    for (let at = source.indexOf("\n", opened) + 1 || to, next; at < to; at = next) {
      const newline = source.indexOf("\n", at);
      next = newline < 0 ? to : Math.min(to, newline + 1);
      const line = source.slice(at, next).replace(/\r?\n$/, ""), prefix = quote ? quote.exec(line)?.[0].length : 0;
      if (prefix == null) break;
      const text = line.slice(prefix).trimStart(), indent = columns(line.slice(prefix, line.length - text.length));
      if (text && indent < column) {
        if (!typst) break;
        contained = false; // Typst reads on to the closing run, even past the item.
      }
      if ((typst || indent <= deepest) && close.test(text)) return { to: at + line.length, closed: true };
      if (contained && (text || quote)) inside = at + line.length;
    }
    return { to: column || quote ? inside : to, closed: false };
  }
  /** End of a formula's line, through a Quarto label and attributes, or null when other text follows. */
  function equationEnd(close, to) {
    const newline = source.indexOf("\n", close);
    const tail = /^[ \t]*(?:\{#[^{}]*\})?[ \t]*(?=\r?$)/.exec(source.slice(close, newline < 0 ? to : Math.min(to, newline)));
    return tail && close + tail[0].length;
  }
  /** Display math opened by a line holding only its delimiter. Outside Typst a blank line ends it. */
  function mathBlockEnd(start, opened, to, column) {
    const token = format === "typst" ? typstTokenAt(source, start, to, comments) : null;
    if (token) return { to: token.to, contentTo: token.contentTo ?? token.to };
    let limit = opened, inside = opened;
    for (let at = source.indexOf("\n", opened) + 1 || to, next; at < to; at = next) {
      const newline = source.indexOf("\n", at);
      next = newline < 0 ? to : Math.min(to, newline + 1);
      const [from, end] = trim(at, next);
      if (from === end) break;
      if (inside === limit && columns(source.slice(at, from)) >= column) inside = end;
      limit = end;
    }
    const close = format === "typst" ? null : mathEnd(opened, limit, source.slice(start, opened));
    return close == null ? { to: inside, contentTo: inside } : { to: equationEnd(close, to) ?? close, contentTo: close };
  }
  /** `body` marks a LaTeX document body, where blank lines make paragraphs as at top level. */
  function typstTableBlock(table, from) {
    return !table.rows ? opaque(from, table.to) : { kind: "table", from, to: table.to, children: table.rows.map(row =>
      ({ kind: "row", from: row[0].from, to: row.at(-1).to, children: row.map(({ from, to, body, kind, ...spans }) => ({ kind: "cell", from, to, ...spans,
        ...(kind === "list" ? { children: blocks(...body) } : { inline: kind === "code" ? [opaque(...body)] : inline(...body, "cell") }) })) })) };
  }
  function blocks(from, to, body = false) {
    /** @type {any[]} */
    const result = []; let at = from;
    const topLevel = from === 0 && to === source.length;
    let beforeTitle = topLevel;
    // A protected block indented into a list item leaves the item open for the lines after it.
    const protect = block => { result.push(itemColumn(result, block.from) ? { ...block, role: "item-continuation" } : block); at = block.to; };
    while (at < to) {
      const newline = source.indexOf("\n", at), lineEnd = newline < 0 ? to : Math.min(to, newline + 1);
      const [start, end] = trim(at, lineEnd), line = source.slice(start, end);
      if (format === "latex" && /^\\(?:title(?![A-Za-z@])|begin\{document\})/.test(line)) beforeTitle = false;
      // Many blocks end before their last line does. The rest of that line is not a blank line.
      if (!line && (body || at > from) && source[at - 1] !== "\n") { at = lineEnd; continue; }
      if (!line && (topLevel || body) && !/[ \t]/.test(source.slice(at, lineEnd))) {
        const blank = [];
        while (at < to) {
          const next = source.indexOf("\n", at), finish = next < 0 ? to : Math.min(to, next + 1);
          if (source.slice(at, finish).trim() || /[ \t]/.test(source.slice(at, finish))) break;
          blank.push(at); at = finish;
        }
        const leading = result.length === 0 && trim(0, blank[0])[0] === blank[0]; // Only whitespace before the blank lines: the start of the document.
        for (let index = leading ? 0 : 1; index < blank.length; index += 2) result.push(prose(blank[index], blank[index]));
        if (at === to && topLevel) result.push(prose(to, to));
        continue;
      }
      // A comment alone on its line is widened to the line start, which is before any indentation.
      const hiddenEnd = comments.get(at) ?? comments.get(start);
      if (!line || hiddenEnd >= end) {
        const trailingList = format === "latex" ? result.at(-1)?.children?.at(-1)?.kind === "item"
          : format === "typst" && result.at(-1)?.kind === "item";
        if (!line && !body && lineEnd === to && trailingList && source[at - 1] === "\n") {
          const caret = at + /^[ \t]*/.exec(source.slice(at, lineEnd))[0].length;
          result.push({ ...prose(caret, caret), to: lineEnd });
        } else if (!line && !body && lineEnd === to && /[ \t]/.test(source.slice(at, lineEnd))) result.push(prose(at, lineEnd));
        at = Math.max(lineEnd, hiddenEnd || 0); continue;
      }
      if (format === "typst" && source[start] === "$" && /\s/.test(source[start + 1] || "")) {
        const token = typstTokenAt(source, start, to, comments);
        const nextLine = token ? source.indexOf("\n", token.to) : -1;
        if (token && !source.slice(token.to, nextLine < 0 ? to : Math.min(to, nextLine)).trim()) {
          result.push({ ...opaque(at, token.to), text: opaque(at, token.contentTo ?? token.to).text }); at = token.to; continue;
        }
      }
      if (format === "typst" && /^<[\p{L}\p{N}_][\p{L}\p{N}_.:-]*>$/u.test(line)) { at = lineEnd; continue; }
      const formula = line.startsWith("$$") && line.length > 4 ? mathEnd(start + 2, end, "$$") : null;
      if (formula != null && equationEnd(formula, lineEnd) != null ||
          format === "typst" && /^\$[ \t]/.test(line) && /[ \t]\$$/.test(line) && mathEnd(start + 1, end, "$") === end) {
        protect({ ...opaque(start, end), text: opaque(start, formula ?? end).text }); continue;
      }
      if (format === "latex" && line.startsWith("\\[")) {
        const finish = mathEnd(start + 2, to, "\\]");
        const after = finish == null ? -1 : source.indexOf("\n", finish);
        if (finish != null && !source.slice(finish, after < 0 ? to : Math.min(after, to)).trim()) {
          result.push(opaque(at, finish)); at = finish; continue;
        }
      }
      // Blank lines do not end a list item, so look past the empty paragraphs they make.
      let last = result.length - 1;
      while (last > 0 && result[last].from === result[last].to) last--;
      const previous = result[last];
      const continuation = previous?.kind === "item" || Boolean(previous && "role" in previous && previous.role === "item-continuation");
      if ((format === "markdown" || format === "quarto") && !continuation && /^(?: {4}|\t)/.test(source.slice(at, lineEnd))) {
        const code = markdownBlockAt(source, at, to);
        if (code) { result.push(opaque(at, code.to)); at = code.to; continue; }
      }
      if (/^\${1,2}$/.test(line)) {
        const math = mathBlockEnd(start, end, to, itemColumn(result, start));
        protect({ ...opaque(start, math.to), text: opaque(start, math.contentTo).text }); continue;
      }
      // LaTeX has no fences: three backticks there are opening quotes. A run closed on its own line is inline code.
      const fence = format === "latex" ? null : /^(?:(`{3,})(?!`|.*\1)|~{3,})/.exec(line);
      if (fence) {
        const column = itemColumn(result, start), deepest = Math.max(column + 3, columns(source.slice(at, start)));
        const { to: finish, closed } = fenceEnd(end, to, fence[0], column, deepest);
        const captions = format === "quarto" && closed ? cellCaptions(source, at, finish) : [];
        if (captions.length) {
          const children = []; let cursor = start;
          for (const caption of captions) {
            const { from, to } = caption, quote = "quote" in caption ? caption.quote : "";
            captionQuote = quote;
            const content = "yaml" in caption ? scalarInline(caption.parts, { kind: "cell", yaml: caption.yaml }) : inline(from, to, "cell");
            captionQuote = "";
            for (const field of content) if (field.id) field.caption = "scalar" in caption ? caption.scalar : quote || true;
            children.push(opaque(cursor, from), { kind: "prose", caption: quote || true, from, to, inline: content });
            cursor = to;
          }
          children.push(opaque(cursor, finish));
          protect({ kind: "container", role: "listing", from: start, to: finish, children });
        } else protect(opaque(start, finish));
        continue;
      }
      const quoted = format === "markdown" || format === "quarto" ? /^((?: {0,3}>)+)[ \t]? {0,3}((`{3,})(?!`|.*\3)|~{3,})/.exec(line) : null;
      if (quoted) {
        const { to: finish } = fenceEnd(end, to, quoted[2], 0, 3, quoted[1].split(">").length - 1);
        protect({ ...opaque(start, finish), text: source.slice(start, finish) }); continue;
      }
      const include = (topLevel || body) && (at === 0 || source[at - 1] === "\n") && !continuation &&
        commentAt(start, end) === commentSpans.length
        ? literalInclude(line, format) : null;
      if (include && (!include.command || !macros.has(include.command))) {
        result.push({ ...opaque(at, end), include: include.path });
        at = lineEnd; continue;
      }
      if ((format === "markdown" || format === "quarto") && at === 0 && line === "---") {
        const close = /^---[ \t]*$/gm; close.lastIndex = lineEnd;
        const found = close.exec(source), finish = found ? found.index + found[0].length : to;
        const metadata = found && yamlFrontMatter(source, found.index, format);
        const settings = found && /^---\r?\n(?:(?:bibliography|bibliography-style):[^\r\n]*\r?\n)+---$/.test(source.slice(at, finish).trim());
        result.push(metadata ? { kind: "container", role: "front-matter", from: at, to: finish, children: metadata.map(block => block.yaml
          ? { kind: block.kind, ...(block.role ? { role: block.role } : {}), from: block.from, to: block.to, level: 1, inline: yamlInline(block) } : opaque(block.from, block.to)) } : settings
            ? { ...opaque(at, finish), presentation: "front-matter", count: source.slice(at, finish).split("\n").length - 2 }
            : opaque(at, finish));
        at = finish; continue;
      }
      if (format === "markdown" || format === "quarto") {
        const fixed = fixedTableAt(source, at, to);
        if (fixed) {
          if (fixed.opaque) result.push(opaque(at, fixed.to));
          else {
            // A rowspan's later lines interleave with neighbouring cells in native source.
            const pieces = fixed.rows.flatMap(row => row.cells.flatMap(cell => cell.lines || [cell]));
            const contents = new Map();
            for (const piece of pieces.sort((a, b) => a.textFrom - b.textFrom)) {
              const content = inline(piece.textFrom, piece.textTo, "cell");
              for (const field of content) if (field.id) field.fixed = piece.fixed;
              contents.set(piece, content);
            }
            result.push({ kind: "table", from: at, to: fixed.to, children: fixed.rows.map(row => ({ kind: "row", from: row.from, to: row.to,
              children: row.cells.map(cell => ({ kind: "cell", from: cell.from, to: cell.to,
                ...(cell.attrs?.colspan ? { colspan: cell.attrs.colspan } : {}), ...(cell.attrs?.rowspan ? { rowspan: cell.attrs.rowspan } : {}),
                ...(cell.lines?.length > 1 ? { children: cell.lines.map(piece => ({ kind: "prose", from: piece.textFrom, to: piece.textTo, inline: contents.get(piece) })) }
                  : { inline: contents.get(cell.lines?.[0] || cell) }) })) })) });
          }
          at = fixed.to; continue;
        }
      }
      if ((format === "markdown" || format === "quarto") && line.includes("|")) {
        const rowParts = (a, b) => { const row = split(a, b, "|"); if (!row) return null; if (source[a] === "|") row.shift(); if (source[b - 1] === "|") row.pop(); return row; };
        const dividerEnd = source.indexOf("\n", lineEnd), dividerTo = dividerEnd < 0 ? to : Math.min(to, dividerEnd + 1);
        const divider = source.slice(lineEnd, dividerTo).trim();
        if (markdownTableDivider(divider)) {
          const rows = [rowParts(start, end)]; let finish = dividerTo;
          while (finish < to) {
            const next = source.indexOf("\n", finish), stop = next < 0 ? to : Math.min(to, next + 1), [a, b] = trim(finish, stop);
            if (!source.slice(a, b).includes("|")) break;
            rows.push(rowParts(a, b)); finish = stop;
          }
          if (rows[0]?.length && rows.every(row => row && row.length === rows[0].length)) {
            result.push({ kind: "table", from: at, to: finish, children: rows.map(row => ({ kind: "row", from: row[0][0], to: row.at(-1)[1],
              children: row.map(([a, b]) => pipeCell(a, b, row === rows[0])) })) });
          } else result.push(opaque(at, finish));
          at = finish; continue;
        }
      }
      const typstTable = format === "typst" ? typstTableAt(source, start, to, comments) : null;
      if (typstTable) {
        result.push(typstTableBlock(typstTable, at));
        at = typstTable.to; continue;
      }
      if (format === "latex") {
        const declaration = /^\\(?:new|renew|provide|NewDocument|RenewDocument|ProvideDocument)/.test(line) ? latexDeclaration(source, start) : null;
        const groupEnd = /^\\begingroup\b/.test(line) ? latexOpaqueEnd(source, start, to, macros) : null;
        const finish = declaration?.to ?? groupEnd;
        if (finish != null && finish <= to) { result.push(opaque(at, finish)); at = finish; continue; }
      }
      const front = format === "latex" ? latexFrontBlock(source, start, to, macros, textGroupEnd) : null;
      if (front) {
        const children = front.parts.map(part => ({ kind: front.heading ? "heading" : "metadata", from: part.from, to: part.to,
          ...(front.heading ? { level: 1 } : {}), ...(front.role ? { role: front.role } : {}), inline: inline(part.from, part.to, "cell") }));
        const extents = front.parts.map(part => ({ from: start, to: front.to, bodyFrom: part.from, bodyTo: part.to }));
        result.push({ kind: "container", from: at, to: front.to, children, extents });
        at = front.to; continue;
      }
      if (format === "latex" && line.startsWith("\\begin{")) {
        const env = environmentAt(source, start, to);
        if (!env?.environment) {
          const unclosed = source.startsWith("\\begin{document}", start);
          const finish = env?.end ?? lineEnd;
          const block = opaque(at, finish);
          result.push(unclosed ? { ...block, documentBody: false } : block);
          at = finish; continue;
        }
        let body = env.openEnd;
        if (source[body] === "[") body = endGroup(body) ?? env.closeStart;
        if (env.environment === "markdown") {
          const region = !macros.has("\\markdown") && !macros.has("\\endmarkdown") && markdownBody(source, env, start);
          result.push(region ? { kind: "container", role: "embedded", from: at, to: env.end, children: embedded(region) } : opaque(at, env.end));
        } else if (environments.get(env.environment) === "list") {
          const mark = fields.length;
          const children = listItems(source, body, env.closeStart, environments, prose, /(?:description|desc)$/.test(env.environment), env.environment === "itemize" && !macros.has("\\item"));
          if (!children) fields.length = mark;
          const ordered = body === env.openEnd && /^(?:enumerate|compactenum|inparaenum|asparaenum)$/.test(env.environment);
          result.push(children ? { kind: "container", list: true, from: at, to: env.end, children, ...(ordered ? { ordered: true } : {}) } : opaque(at, env.end));
        } else if (environments.has(env.environment)) {
          const children = proseChildren(source, env, { fields, comments, environments, blocks: (a, b) => blocks(a, b, env.environment === "document"), prose, inline, closeGroup: textGroupEnd });
          result.push(children ? { kind: "container", from: at, to: env.end, children, ...(env.environment === "document" ? { documentBody: true } : {}),
            ...(/^(?:quote|quotation)$/.test(env.environment) ? { role: "quote" } : {}) } : opaque(at, env.end));
        } else if (/^figure\*?$/.test(env.environment)) {
          const caption = ["\\includegraphics", "\\caption", "\\label"].some(name => macros.has(name)) ? null : latexFigureCaption(source, env, comments, true);
          // inline() reads the caption; it stays editable only if each piece is a field or an object captionObject allows.
          const mark = fields.length, children = caption && [{ ...prose(caption.from, caption.to), caption: true }];
          const accepted = children && (caption.literal || children[0].inline.every(item =>
            item.id ? !item.extents.some(extent => extent.code === "verb") && !/(?:^|[^\\])_/.test(item.text)
              : captionObject.test(source.slice(item.from, item.to))));
          if (!accepted) fields.length = mark;
          result.push(accepted ? { kind: "container", role: "figure", image: caption.image, from: at, to: env.end, children } : opaque(at, env.end));
        } else if (/^algorithm\*?$/.test(env.environment)) {
          result.push(floatBlock(at, env, latexAlgorithmFloat(source, env, comments, macros)));
        } else if (/^(?:table\*?|threeparttable)$/.test(env.environment)) {
          const floatAt = env.environment === "threeparttable" ? latexThreepartFloat : latexTableFloat;
          const own = ["\\tnote", "\\item"].some(name => macros.has(name) && source.slice(at, env.end).includes(name));
          result.push(floatBlock(at, env, customTables || own || ["\\caption", "\\label"].some(name => macros.has(name)) ? null
            : floatAt(source, env, comments, latexRows, resizedAt)));
        } else {
          const rows = latexRows(env);
          result.push(rows ? latexTable(at, env.end, rows) : opaque(at, env.end));
        }
        if (env.environment === "document" && env.end < to) { if (source.slice(env.end, to).trim()) result.push(opaque(env.end, to)); at = to; }
        else at = env.end;
        continue;
      }
      const resized = format === "latex" && line.startsWith("\\resizebox") ? resizedAt(start, to) : null;
      if (resized) { result.push(latexTable(at, resized.to, resized.rows)); at = resized.to; continue; }
      const typstText = format === "typst" ? typstTextBlockAt(source, start, to, comments) : null;
      if (typstText) {
        const [part] = typstText.parts;
        // A native inline style can occupy an entire prose line. Keep its
        // paragraph owner so applying or removing the style preserves selection.
        if (part.mark && part.wrapper.to === typstText.to && typstText.to <= end &&
            /^#(?:strong|emph|super|sub)\[$/.test(source.slice(start, part.from)) &&
            (!source[typstText.to] || /\s/.test(source[typstText.to]))) {
          const body = source.slice(part.from, part.to).trim();
          if (body && !/[\r\n]/.test(source.slice(part.from, part.to)) &&
              !/^(?:#(?!\b(?:strong|emph|super|sub)\[)|={1,6}\s|[-+/]\s|\d+[.)]\s|```|\$\s)/.test(body)) {
            result.push(prose(continuation ? start : at, lineEnd));
            at = lineEnd;
            continue;
          }
        }
        const children = typstText.parts.flatMap(part => {
          if (part.table) return [typstTableBlock(part.table, part.from)];
          if (part.blocks && !part.role && part.kind !== "heading") {
            const body = blocks(part.from, part.to);
            return body.length ? body : [prose(part.from, part.to)];
          }
          const content = part.codec ? scalarInline(typstStringRuns(source, part.from, part.to), { kind: part.kind, codec: part.codec }) : inline(part.from, part.to, part.kind, part.mark ? [part.mark] : [], undefined, part.wrapper ? [part.wrapper] : []);
          return [{ kind: part.kind, from: part.from, to: part.to, ...(part.kind === "heading" ? { level: 1 } : {}), ...(part.role ? { role: part.role } : {}), inline: content }];
        });
        const own = typstText.parts.filter(part => !part.mark);
        const extents = own.map(part => ({ from: part.item?.from ?? start, to: part.item?.to ?? typstText.to, bodyFrom: part.from, bodyTo: part.to }));
        // Items are extents of their own inside the call, so that copying keeps each one whole.
        if (own[0]?.item) extents.unshift({ from: start, to: typstText.to, bodyFrom: own[0].item.from, bodyTo: own.at(-1).item.to });
        result.push({ kind: "container", role: typstText.role, image: typstText.image, from: at, to: typstText.to, children, extents });
        at = typstText.to; continue;
      }
      if (format === "typst" && /^#(?:block|quote)\b/.test(line)) {
        const call = /^#(block|quote)/.exec(line); let body = start + call[0].length;
        if (source[body] === "(") body = endGroup(body) ?? to;
        while (/\s/.test(source[body] || "")) body++;
        const finish = source[body] === "[" ? endGroup(body) : null;
        if (finish != null && finish <= to) {
          result.push({ kind: "container", from: at, to: finish, children: blocks(body + 1, finish - 1),
            ...(call[1] === "quote" ? { role: "quote" } : {}) });
          at = finish; continue;
        }
      }
      if ((format === "markdown" || format === "quarto") && /^:::\s*\{[^{}]*\}$/.test(line)) {
        const close = /^:::[ \t]*$/gm; close.lastIndex = lineEnd;
        const found = close.exec(source);
        if (found && found.index < to) { result.push({ kind: "container", from: at, to: found.index + found[0].length, children: blocks(lineEnd, found.index) }); at = found.index + found[0].length; continue; }
      }
      const nativeBlock = format === "markdown" || format === "quarto" ? markdownBlockAt(source, at, to, continuation, previous?.kind === "table") : null;
      if (nativeBlock) {
        if (nativeBlock.kind === "opaque") result.push(opaque(at, nativeBlock.to));
        else {
          if (nativeBlock.caption) {
            const content = inline(nativeBlock.bodyFrom, nativeBlock.bodyTo, "prose");
            for (const field of content) if (field.id) field.caption = nativeBlock.caption;
            result.push({ kind: "container", role: nativeBlock.role, from: at, to: nativeBlock.to,
              extents: [{ from: at, to: nativeBlock.to, bodyFrom: nativeBlock.bodyFrom, bodyTo: nativeBlock.bodyTo }],
              children: [{ kind: "prose", caption: true, from: nativeBlock.bodyFrom, to: nativeBlock.bodyTo, inline: content }] });
          } else if (nativeBlock.kind === "container") result.push({ kind: "container", role: nativeBlock.role, from: at, to: nativeBlock.to,
            children: (nativeBlock.parts || [nativeBlock]).map(part => ({ kind: "prose", from: part.bodyFrom, to: part.bodyTo,
              inline: inline(part.bodyFrom, part.bodyTo, "prose") })) });
          else result.push({ kind: nativeBlock.kind, from: at, to: nativeBlock.to,
            inline: inline(nativeBlock.bodyFrom, nativeBlock.bodyTo, nativeBlock.kind, [], nativeBlock.task ? undefined : nativeBlock.marker),
            ...(nativeBlock.level ? { level: nativeBlock.level } : {}), ...(nativeBlock.marker ? { marker: nativeBlock.marker } : {}),
            ...(nativeBlock.role ? { role: nativeBlock.role } : {}), ...(nativeBlock.task ? { task: nativeBlock.task } : {}) });
        }
        at = nativeBlock.to; continue;
      }
      const latexHeading = format === "latex" ? latexHeadingStart(line) : null;
      const lineHeading = format === "latex" ? null
        : new RegExp(format === "typst" ? "^(={1,6}) +" : "^(#{1,6}) +").exec(source.slice(start, lineEnd));
      if (latexHeading || lineHeading) {
        const body = start + (latexHeading?.length ?? lineHeading[0].length);
        const finish = format === "latex" ? textGroupEnd(body - 1) : end;
        const suffix = finish == null ? "" : source.slice(finish, end);
        const safeSuffix = /^(?:[ \t]*\\label\{[^{}\\%\r\n]+\})*[ \t]*(?:%[^\r\n]*)?$/.test(suffix);
        if (finish != null && (format !== "latex" || safeSuffix && (!suffix.includes("\\label") || !macros.has("\\label")))) {
          const level = latexHeading?.level ?? lineHeading[1].length;
          const extents = format === "latex" ? { extents: [{ from: start, to: end, bodyFrom: body, bodyTo: finish - 1 }] } : {};
          result.push({ ...prose(body, format === "latex" ? finish - 1 : lineEnd, "heading", { level }), from: at, to: lineEnd, ...extents }); at = lineEnd; continue;
        }
      }
      const taskHead = format === "typst" && /^-[ \t]+\[([ xX/-])\](?=[ \t]|$)/.exec(line);
      const taskItem = (head, finish) => {
        const boxAt = start + head[0].length - 2;
        const body = boxAt + 2 + /^[ \t]*/.exec(source.slice(boxAt + 2, finish))[0].length;
        return { ...prose(body, finish, "item"), from: at, to: finish, task: { box: head[1], boxAt } };
      };
      // A line that starts with a link or text call holding its body is a paragraph, not an object.
      const bodied = format === "typst" && /^#[A-Za-z_][\w-]*[([]/.test(line) && typstTokenAt(source, start, to, comments)?.bodyFrom != null;
      if (format === "typst" && (bodied || !line.startsWith("#"))) {
        let finish = lineEnd;
        for (let scan = start; scan < finish; scan++) {
          if (comments.has(scan)) { scan = comments.get(scan) - 1; continue; }
          const link = linkEnd(scan, finish);
          if (link) { scan = link - 1; continue; }
          if (source[scan] === "\\") { scan++; continue; }
          if (source[scan] === "`") {
            const marker = /^`+/.exec(source.slice(scan, finish))[0];
            const end = source.indexOf(marker, scan + marker.length);
            if (end < 0 || end >= finish) break;
            scan = end + marker.length - 1; continue;
          }
          if (source[scan] === "#" || source[scan] === "$") {
            const token = typstTokenAt(source, scan, to, comments);
            // The rest of a body's last line belongs to the paragraph, and may start the next call.
            if (token && token.to > finish) finish = token.bodyFrom == null ? token.to : Math.min(to, source.indexOf("\n", token.to - 1) + 1 || to);
            if (token) scan = token.to - 1;
          }
        }
        if (finish > lineEnd) { result.push(taskHead ? taskItem(taskHead, finish) : prose(start, finish)); at = finish; continue; }
      }
      const inlineEnd = format === "latex" ? latexInlineStart(source, start, to, macros, textGroupEnd) : null;
      if (inlineEnd != null) {
        const nextLine = inlineEnd > lineEnd ? source.indexOf("\n", inlineEnd) : -1;
        const finish = inlineEnd > lineEnd ? nextLine < 0 ? to : Math.min(to, nextLine + 1) : lineEnd;
        result.push(prose(at, finish)); at = finish; continue;
      }
      const item = format === "latex" ? null : (format === "typst" ? /^(?:[-+] |\d+[.)] |\/ +)/ : /^(?:[-+] |\d+[.)] )/).exec(source.slice(start, lineEnd));
      if (taskHead) result.push(taskItem(taskHead, lineEnd));
      else if (item) result.push({ ...prose(start + item[0].length, lineEnd, "item", { marker: item[0] }), from: at, to: lineEnd });
      else if ((format === "markdown" || format === "quarto") && /^<\/?[A-Za-z][\w:-]*(?:\s|>)/.test(line) || format === "latex" && /^\\/.test(line) && !escapeAt(source, start, format) && !/^\\(?:textbf|emph|textit)\{/.test(line) || format === "typst" && /^#/.test(line) && !bodied && !/^#(?:strong|emph)\[/.test(line) || /^(?:```|~~~|:::|---$)/.test(line)) {
        const finish = protectedEnd(start, lineEnd, to);
        const block = opaque(at, finish);
        const setup = format === "latex" && beforeTitle && /^\\(?:documentclass|usepackage|newtheorem)(?=\s|\[|\{)/.exec(block.text.trimStart());
        let standalone = false;
        if (setup) {
          let argument = trim(start + setup[0].length, finish)[0];
          if (source[argument] === "[") argument = trim(markedGroupEnd(argument, finish) ?? finish, finish)[0];
          if (source[argument] === "{") {
            let close = markedGroupEnd(argument, finish);
            if (close != null && setup[0] === "\\newtheorem") {
              argument = trim(close, finish)[0];
              if (source[argument] === "[") argument = trim(markedGroupEnd(argument, finish) ?? finish, finish)[0];
              close = source[argument] === "{" ? markedGroupEnd(argument, finish) : null;
              if (close != null) {
                argument = trim(close, finish)[0];
                if (source[argument] === "[") close = markedGroupEnd(argument, finish);
              }
            }
            standalone = close != null && !opaque(close, finish).text.trim();
          }
        }
        if (standalone) {
          let previousIndex = result.length - 1;
          while (previousIndex >= 0 && result[previousIndex].kind === "prose" && result[previousIndex].from === result[previousIndex].to) previousIndex--;
          const previous = result[previousIndex];
          const gap = previous?.presentation === "preamble" ? opaque(previous.to, at).text : null;
          if (gap != null && !gap.trim()) {
            const droppedFields = new Set(result.slice(previousIndex + 1).flatMap(block => block.inline));
            while (droppedFields.has(fields.at(-1))) fields.pop();
            result.length = previousIndex + 1;
            previous.to = finish;
            previous.text += gap + block.text;
          } else result.push({ ...block, presentation: "preamble" });
        } else {
          result.push(format === "latex" && block.text.trim() === "\\maketitle"
            ? { ...block, presentation: "make-title" } : block);
        }
        at = finish; continue;
      }
      else result.push(prose(format === "typst" && continuation ? start : at, lineEnd));
      at = lineEnd;
    }
    // Nothing but comments or blank lines: one place to type, whose plan first adds the newlines it needs.
    if ((topLevel || body) && !result.length) { result.push(prose(to, to)); result[0].inline[0].gap = true; }
    if (!topLevel && !body && /(?:\r?\n)[ \t]*(?:\r?\n)$/.test(source.slice(from, to)) && result.at(-1)?.to < to) result.push(prose(to, to));
    return result;
  }
  if (format === "org") {
    const content = orgBlocks(source, { field: scalarInline, opaque });
    // Empty paragraphs are filled in between Org nodes after mapping the tree.
    fields.sort((a, b) => a.from - b.from);
    fields.forEach((field, index) => { field.id = `f${index}`; });
    return { source, format, blocks: content, fields, commentSpans };
  }
  /** @type {any[]} */
  let content;
  try { content = source.length ? blocks(0, source.length) : [prose(0, 0)]; } catch (error) {
    if (!(error instanceof TooDeep)) throw error;
    fields.length = 0; // No end inside the document is sure, so all of it is one protected object.
    content = [opaque(0, source.length)];
  }
  return { source, format, blocks: content, fields, commentSpans };
}
