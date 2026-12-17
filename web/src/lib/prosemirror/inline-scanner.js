const latexMathRanges = source => {
  const ranges = [];
  const pattern = /\$\$?[\s\S]*?\$\$?|\\\([\s\S]*?\\\)/g;
  for (const match of source.matchAll(pattern)) ranges.push([match.index, match.index + match[0].length]);
  return ranges;
};

const insideRanges = (position, ranges) => ranges.some(([start, end]) => position >= start && position < end);

function overlayEnd(source, start) {
  if (source[start] !== "<") return null;
  let braces = 0;
  for (let at = start + 1; at < source.length; at++) {
    if (source[at] === "\\") { at++; continue; }
    if (source[at] === "{") braces++;
    else if (source[at] === "}") braces = Math.max(0, braces - 1);
    else if (source[at] === ">" && braces === 0) return at + 1;
    else if (source[at] === "\n" && braces === 0) return null;
  }
  return null;
}

export function balancedGroupEnd(source, start, open, close) {
  if (source[start] !== open) return null;
  let depth = 0, quote = null;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") { i++; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === '"' && open !== "{") { quote = char; continue; }
    if (char === open) depth++;
    else if (char === close && --depth === 0) return i + 1;
  }
  return null;
}

/** Capture native literal-code and escaped-special spans as one source object. */
export function scanInlineCode(source, format) {
  const spans = [];
  const escaped = index => {
    let slashes = 0;
    for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1;
  };
  if (format === "latex") {
    // Native inline objects must end before the surrounding prose resumes.
    for (const match of source.matchAll(/\\-|\\tikz(?![A-Za-z@])/g)) {
      if (escaped(match.index)) continue;
      if (match[0] === "\\-") {
        spans.push({ from: match.index, to: match.index + 2, value: match[0], visible: "\u00ad" });
        continue;
      }
      let at = match.index + match[0].length;
      while (/[ \t]/.test(source[at] || "")) at++;
      if (source[at] === "[") {
        const end = balancedGroupEnd(source, at, "[", "]");
        if (end == null) continue;
        at = end;
        while (/[ \t]/.test(source[at] || "")) at++;
      }
      let end = null;
      if (source[at] === "{") end = balancedGroupEnd(source, at, "{", "}");
      else if (/^\\(?:draw|path|fill|filldraw|node)(?![A-Za-z@])/.test(source.slice(at))) {
        for (; at < source.length; at++) {
          if (source[at] === "\\") { at++; continue; }
          if (source[at] === "%" || /[\r\n]/.test(source[at])) break;
          if (source[at] === "{" || source[at] === "[") {
            const close = balancedGroupEnd(source, at, source[at], source[at] === "{" ? "}" : "]");
            if (close == null) break;
            at = close - 1;
          } else if (source[at] === ";") { end = at + 1; break; }
        }
      }
      if (end != null) spans.push({ from: match.index, to: end, value: source.slice(match.index, end) });
    }
    for (const match of source.matchAll(/\\lstinline(?![A-Za-z@])(\*)?/g)) {
      if (escaped(match.index)) continue;
      let at = match.index + match[0].length;
      while (/[ \t]/.test(source[at] || "")) at++;
      if (source[at] === "[") {
        const optionsEnd = balancedGroupEnd(source, at, "[", "]");
        if (optionsEnd == null || /[\r\n]/.test(source.slice(at, optionsEnd))) continue;
        at = optionsEnd;
        while (/[ \t]/.test(source[at] || "")) at++;
      }
      const delimiter = source[at];
      if (!delimiter || /[\s\r\n]/.test(delimiter)) continue;
      if (delimiter === "{") {
        const close = balancedGroupEnd(source, at, "{", "}");
        if (close == null || /[\r\n]/.test(source.slice(at, close))) continue;
        spans.push({
          from: match.index, to: close,
          value: source.slice(match.index, close),
          visible: source.slice(at + 1, close - 1), code: true,
        });
        continue;
      }
      const close = source.indexOf(delimiter, at + 1);
      if (close < 0 || /[\r\n]/.test(source.slice(at, close + 1))) continue;
      spans.push({
        from: match.index, to: close + 1,
        value: source.slice(match.index, close + 1),
        visible: source.slice(at + 1, close), code: true,
      });
    }
    for (const match of source.matchAll(/\\(?:verb|Verb)(?![A-Za-z@])(\*)?([^\s])([^\r\n]*?)\2/g)) {
      if (escaped(match.index)) continue;
      if (spans.some(span => span.from <= match.index && match.index < span.to)) continue;
      spans.push({ from: match.index, to: match.index + match[0].length, value: match[0], visible: match[3], code: true });
    }
  } else if (format === "typst") {
    for (let at = 0; at < source.length;) {
      if (source[at] !== "`" || escaped(at)) { at++; continue; }
      let size = 1;
      while (source[at + size] === "`") size++;
      const delimiter = "`".repeat(size);
      let close = source.indexOf(delimiter, at + size);
      while (close >= 0 && escaped(close)) close = source.indexOf(delimiter, close + size);
      if (close < 0 || /[\r\n]/.test(source.slice(at, close + size))) { at += size; continue; }
      const value = source.slice(at, close + size);
      spans.push({ from: at, to: close + size, value, visible: source.slice(at + size, close), code: true });
      at = close + size;
    }
    for (const match of source.matchAll(/\\([\\{}#*_$@\[\]\-+/=.])/g)) {
      if (spans.some(span => span.from <= match.index && match.index < span.to)) continue;
      spans.push({ from: match.index, to: match.index + match[0].length, value: match[0], visible: match[1], code: false });
    }
  }
  return spans.sort((a, b) => a.from - b.from || b.to - a.to);
}

function quotedEnd(source, start) {
  if (source[start] !== '"') return null;
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") { i++; continue; }
    if (source[i] === '"') return i + 1;
  }
  return null;
}

function typstExpressionEnd(source, start, name) {
  let at = start + 1;
  if (source[at] === "(") {
    at = balancedGroupEnd(source, at, "(", ")");
    if (at == null) return null;
  } else if (source[at] === '"') {
    at = quotedEnd(source, at);
    if (at == null) return null;
  } else {
    const identifier = /^[A-Za-z_][\w-]*/.exec(source.slice(at));
    if (!identifier) return null;
    at += identifier[0].length;
  }

  while (at < source.length) {
    const beforeSpace = at;
    while (/[ \t]/.test(source[at] || "\0")) at++;
    if (source[at] === ".") {
      const member = /^\.[A-Za-z_][\w-]*/.exec(source.slice(at));
      if (!member) { at = beforeSpace; break; }
      at += member[0].length;
      continue;
    }
    const opener = source[at];
    const closer = opener === "(" ? ")" : opener === "[" ? "]" : opener === "{" ? "}" : null;
    if (closer) {
      const end = balancedGroupEnd(source, at, opener, closer);
      if (end == null) return null;
      at = end;
      continue;
    }
    if (name === "context" && at > beforeSpace) {
      const expression = /^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*/.exec(source.slice(at));
      if (expression) { at += expression[0].length; name = ""; continue; }
    }
    at = beforeSpace;
    break;
  }

  // Typst permits a label immediately after a block expression. It belongs
  // to that native object, rather than to the following prose.
  let labelStart = at;
  while (/[ \t]/.test(source[labelStart] || "\0")) labelStart++;
  const label = /^<[A-Za-z_][\w:.-]*>/.exec(source.slice(labelStart));
  if (label) at = labelStart + label[0].length;
  return at;
}

/**
 * Find unsupported, self-contained inline constructs. An unbalanced or
 * multiline construct is deliberately left to the block level protector.
 * @param {string} source
 * @param {"latex" | "typst"} format
 * @param {Set<string>} known
 */
export function scanUnknownInline(source, format, known) {
  const matches = [];
  if (format === "latex") {
    const math = latexMathRanges(source);
    const comments = [];
    for (const match of source.matchAll(/(^|[^\\])%[^\n]*/g)) comments.push([match.index + match[1].length, match.index + match[0].length]);
    const command = /\\([A-Za-z@]+|.)/g;
    let coveredEnd = -1;
    for (const found of source.matchAll(command)) {
      const start = found.index;
      if (start < coveredEnd || insideRanges(start, math) || insideRanges(start, comments)) continue;
      const name = found[1];
      if (known.has(name) || name.length === 1 && /[^A-Za-z@]/.test(name)) continue;
      let end = start + found[0].length;
      if (source[end] === "*") end++;
      // Preserve option groups and all consecutive required arguments as one
      // atom. Braces may nest; an unmatched opener is unsafe at block level.
      while (true) {
        let groupStart = end;
        while (/[ \t]/.test(source[groupStart] || "\0")) groupStart++;
        const opener = source[groupStart];
        if (format === "latex" && opener === "<") {
          const groupEnd = overlayEnd(source, groupStart);
          if (groupEnd == null) { end = null; break; }
          end = groupEnd;
          continue;
        }
        if (opener !== "[" && opener !== "{") break;
        const groupEnd = balancedGroupEnd(source, groupStart, opener, opener === "[" ? "]" : "}");
        if (groupEnd == null) { end = null; break; }
        end = groupEnd;
      }
      if (end == null || /[\r\n]/.test(source.slice(start, end))) return [];
      matches.push({ from: start, to: end, value: source.slice(start, end) });
      coveredEnd = end;
    }
    return matches;
  }

  const math = latexMathRanges(source);
  const comments = [];
  for (const match of source.matchAll(/(^|[^\\])\/\/[^\n]*/g)) comments.push([match.index + match[1].length, match.index + match[0].length]);
  const functionPattern = /(?<!\\)#([A-Za-z_][\w-]*)\b|(?<!\\)#(?=[("'])/g;
  let coveredEnd = -1;
  for (const found of source.matchAll(functionPattern)) {
    const start = found.index;
    const name = found[1] || "";
    if (start < coveredEnd || insideRanges(start, math) || insideRanges(start, comments) || name && known.has(name)) continue;
    const end = typstExpressionEnd(source, start, name);
    if (end == null || /[\r\n]/.test(source.slice(start, end))) return [];
    matches.push({ from: start, to: end, value: source.slice(start, end) });
    coveredEnd = end;
  }
  return matches;
}
export const supportedLatexCommands = new Set([
  "section", "subsection", "subsubsection", "chapter", "textbf", "emph", "textit", "newthought",
  "cite", "citep", "citet", "citeauthor", "citeyear", "citealt", "citealp",
  "parencite", "textcite", "autocite", "smartcite", "cref", "Cref", "vref", "Vref",
  "label", "ref", "eqref", "pageref", "autoref", "includegraphics", "caption", "centering", "item",
  "begin", "end", "noindent", "linewidth", "columnwidth", "tau", "textwidth", "text", "mathrm", "frac", "left", "right",
  "bf", "it", "em", "bfseries", "itshape", "texttt", "textsc", "textrm", "textsf", "textsuperscript", "textsubscript", "underline", "textcolor", "href", "hyperref", "hypertarget", "hyperlink", "verbatim",
  "opening", "closing", "question", "encl", "cc", "cvitemwithcomment", "cvlistitem",
  "captionof", "subcaptionbox",
  "hline", "toprule", "midrule", "bottomrule", "cline", "cmidrule", "multicolumn", "multirow", "resizebox", "raggedright", "arraybackslash",
  "lstinline", "verb", "Verb",
  "printbibliography",
]);
export const supportedTypstCommands = new Set([
  "strong", "emph", "overline", "upper", "lower", "figure", "cite", "ref", "show", "set", "let", "import", "include", "for", "assumption", "theorem", "proof",
  "lemma", "proposition", "corollary", "definition", "example", "remark", "underline", "strike", "smallcaps", "text", "highlight", "super", "sub",
]);
/** Typst source of the same length with closed raw and same-line math spans covered, so their markers are not read. */
function coverTypstLiterals(source) {
  if (!/[*_]/.test(source) || !/[`$]/.test(source)) return source;
  const cover = length => "`".repeat(length);
  let text = "", at = 0;
  for (const span of scanInlineCode(source, "typst")) {
    if (!span.code) continue;
    text += source.slice(at, span.from) + cover(span.to - span.from);
    at = span.to;
  }
  return (text + source.slice(at)).replace(/\\[\s\S]|\$(?:\\.|[^$\\\r\n])+\$/g, found => found[0] === "$" ? cover(found.length) : found);
}
/** Find bounded strong/emphasis wrappers and keep their native nesting order. */
export function scanNestedMarkWrappers(source, format) {
  const candidates = [];
  if (format === "latex") {
    for (const match of source.matchAll(/\\(textbf|emph|textit)\b/g)) {
      let open = match.index + match[0].length;
      while (/[ \t]/.test(source[open] || "\0")) open++;
      if (source[open] !== "{") continue;
      const end = balancedGroupEnd(source, open, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      candidates.push({
        from: match.index, to: end, contentFrom: open + 1, contentTo: end - 1,
        markType: match[1] === "textbf" ? "strong" : "em",
        open: source.slice(match.index, open + 1), close: "}",
      });
    }
    return candidates;
  }
  for (const match of source.matchAll(/#(strong|emph)\b/g)) {
    let open = match.index + match[0].length;
    while (/[ \t]/.test(source[open] || "\0")) open++;
    if (source[open] !== "[") continue;
    const end = balancedGroupEnd(source, open, "[", "]");
    if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
    candidates.push({
      from: match.index, to: end, contentFrom: open + 1, contentTo: end - 1,
      markType: match[1] === "strong" ? "strong" : "em", open: source.slice(match.index, open + 1), close: "]",
    });
  }
  for (const match of source.matchAll(/#quote\b/g)) {
    let open = match.index + match[0].length;
    while (/[ \t]/.test(source[open] || "")) open++;
    let markType = "enquote";
    if (source[open] === "(") {
      const argsEnd = balancedGroupEnd(source, open, "(", ")");
      if (argsEnd == null) continue;
      const args = source.slice(open + 1, argsEnd - 1).trim();
      if (args !== "quotes: false" && args !== "quotes: true") continue;
      markType = args === "quotes: false" ? "typst_quote" : "enquote";
      open = argsEnd;
      while (/[ \t]/.test(source[open] || "")) open++;
    }
    if (source[open] !== "[") continue;
    const end = balancedGroupEnd(source, open, "[", "]");
    if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
    candidates.push({
      from: match.index, to: end, contentFrom: open + 1, contentTo: end - 1,
      markType, open: source.slice(match.index, open + 1), close: "]",
    });
  }
  source = coverTypstLiterals(source);
  const escaped = index => {
    let slashes = 0;
    for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1;
  };
  const word = char => Boolean(char && /[\p{L}\p{N}]/u.test(char));
  // An escaped marker is text, so it does not make a double marker with the next one.
  const doubles = (index, marker) => source[index - 1] === marker && !escaped(index - 1);
  for (let at = 0; at < source.length; at++) {
    const marker = source[at];
    if ((marker !== "*" && marker !== "_") || escaped(at) || doubles(at, marker) || source[at + 1] === marker) continue;
    if (marker === "_" && word(source[at - 1])) continue;
    if (/\s/.test(source[at + 1] || "\0")) continue;
    let close = at + 1;
    for (; close < source.length; close++) {
      if (source[close] !== marker || escaped(close) || doubles(close, marker) || source[close + 1] === marker) continue;
      if (marker === "_" && word(source[close + 1])) continue;
      if (/\s/.test(source[close - 1] || "\0")) continue;
      break;
    }
    if (close >= source.length || close === at + 1) continue;
    candidates.push({
      from: at, to: close + 1, contentFrom: at + 1, contentTo: close,
      markType: marker === "*" ? "strong" : "em", open: marker, close: marker,
    });
    at = close;
  }
  return candidates;
}

const latexDimension = String.raw`\[[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:pt|em|ex|cm|mm|in|bp|pc|dd|cc|sp|mu|\\[A-Za-z]+)\]`;
const latexLineBreak = new RegExp(String.raw`(?:\\\\\*?(?:${latexDimension})?|\\newline(?![A-Za-z@])(?:\{\})?)[ \t]*(?:\r?\n)?(?:[ \t]*\{\})?`, "y");

// Explicit LaTeX line breaks. Escaped backslashes are consumed in pairs so that
// `\\%` is a break followed by a percent sign, and `\%\\` is an escaped percent
// followed by a break. A `{}` after the break keeps the next `*` or `[` out of it.
export function scanLatexLineBreaks(source) {
  const candidates = [];
  for (let i = 0; i < source.length;) {
    if (source[i] !== "\\") { i++; continue; }
    latexLineBreak.lastIndex = i;
    const match = latexLineBreak.exec(source);
    if (match) {
      candidates.push({ from: i, to: i + match[0].length, hardBreak: true, value: match[0] });
      i += match[0].length;
    } else i += 2;
  }
  return candidates;
}
