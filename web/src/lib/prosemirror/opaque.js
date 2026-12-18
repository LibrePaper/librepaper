import { scanTypstLiteralLayout } from "./typst-literal-layout.js";
import { latexCodeBoundary } from "./latex-code-boundaries.js";
import { parseLatexLayout } from "./latex-layout.js";
import { scanTypstPlaceCalls } from "./typst-inline-objects.js";
import { typstLiteralRect } from "./typst-rect.js";
import { parseLatexTableFloat } from "./texfloat.js";
import { parseLatexThreeParttable } from "./latex-threeparttable.js";
import { parseLatexBeamerOrAlgorithm } from "./latex-beamer.js";
import { parseLatexHeading, parseTypstHeadingCall } from "./headings.js";
import { balancedGroupEnd, scanInlineCode, scanNestedMarkWrappers, scanUnknownInline, supportedLatexCommands, supportedTypstCommands, typstBrackets } from "../prosemirror-shared/inline-scanner.js";
import { latexEnvironment, latexListParts, typstBlockQuoteArgs } from "../prosemirror-shared/advanced.js";
import { cvEntryRange, parseLatexBodyClassField, parseLatexClassParagraph, parseLatexCvItem, scanLatexRuninHeading, scanLatexSidenotes } from "./latex-classes.js";
import { latexEnvironmentDefinitionEnd } from "./latex-macros.js";
import { scanSymbols } from "./symbols.js";
import { scanTypstScripts } from "./typst-script.js";
import { scanStyleInline, typstLiteralBoxSpans } from "./styles.js";
import { typstLiteralContextEnd, scanTypstInlineObjects, typstContentCall, typstScope } from "./typst-content-calls.js";
import { coverTypstBareUrls } from "./typst-inline-objects.js";
import { findLinkCandidates } from "./links.js";
import { parseLatexTableStructure } from "./latex-tables.js";
import { parseLatexFigureLayout } from "./latex-figure-layouts.js";

// Keep constructs outside the small visual grammar as exact native-source
// blocks. Classification happens on complete lines so command arguments are
// never mistaken for independent commands.
const supportedLatexEnvironments = new Set([
  "figure", "figure*", "wrapfigure", "marginfigure", "equation", "equation*", "align", "align*", "otherlanguage",
  "acknowledgments", "enumerate*", "gather", "gather*", "enumerate", "itemize", "compactitem", "inparaenum", "abstract", "frontmatter", "questions", "letter", "theorem", "proof", "lemma",
  "frame", "algorithm", "appendices", "refsection",
  "proposition", "corollary", "definition", "example", "assumption", "parts", "choices", "oneparchoices", "solution", "IEEEkeywords", "tabular", "tabular*", "tabularx", "longtable", "tblr", "center", "minipage", "flushleft", "flushright", "quote", "quotation", "multicols", "description", "spacing", "landscape", "verse", "tcolorbox", "mdframed", "fullwidth",

]);
const supportedTypstBlockCommands = new Set([...supportedTypstCommands, "align", "block", "columns", "par", "list", "enum", "terms", "stack", "table"]);
// A figure accepted as subfloat panels owns its \subfloat commands. Their captions
// may hold a lone [ or " and their bodies may span lines, which the token scan below
// rejects. Every other \subfloat stays an unknown command, including one in an
// environment whose body is not parsed as blocks, where the figure would become prose.
// A newline stands in, so a preceding \hfill does not take the options as its own.
const proseBodyEdge = /\\(begin|end)\{(?:center|flushleft|flushright|quote|quotation|acknowledgments|enumerate\*|multicols|spacing|landscape|verse|minipage|description|otherlanguage|enumerate|itemize)\}/g;
function hideSubfloatPanels(source) {
  if (!source.includes("\\subfloat")) return source;
  return source.replace(/\\begin\{(figure\*?)\}[\s\S]*?\\end\{\1\}/g, (figure, _environment, at) => {
    let depth = 0;
    for (const edge of source.slice(0, at).matchAll(proseBodyEdge)) depth += edge[1] === "begin" ? 1 : -1;
    return depth === 0 && parseLatexFigureLayout(figure, () => [])?.attrs.figureLayout === "subfloat"
      ? figure.replace(/\\subfloat(?![A-Za-z@])/g, "\n") : figure;
  });
}
function isLatexUnsafe(line, environments = supportedLatexEnvironments) {
  line = hideSubfloatPanels(line);
  // These bounded class fields are projected as literal body paragraphs.
  if (parseLatexBodyClassField(line, () => [])) return false;
  if (parseLatexCvItem(line) || parseLatexClassParagraph(line, () => []) || parseLatexHeading(line) || scanLatexRuninHeading(line)) return false;
  for (const span of scanLatexSidenotes(line).reverse()) line = line.slice(0, span.from) + line.slice(span.contentFrom, span.contentTo) + line.slice(span.to);
  if (/\\onslide(?![A-Za-z@])/.test(line)) {
    for (const span of scanStyleInline(line, "latex").filter(item => item.type === "beamer_overlay").reverse()) {
      line = line.slice(0, span.from) + line.slice(span.contentFrom, span.contentTo) + line.slice(span.to);
    }
  }
  if (/^\s*\\(?:footnotetext|marginpar|alert)\b/.test(line) && scanStyleInline(line.trim(), "latex").some(span => span.from === 0 && span.to === line.trim().length)) return false;
  if (/^\s*\\(?:fbox|framebox|colorbox|fcolorbox|scalebox|raisebox|parbox)\b/.test(line)) {
    const value = line.trim();
    const boxes = scanStyleInline(value, "latex").filter(span => span.type === "latex_box");
    if (boxes.length && boxes[0].from === 0 && boxes.at(-1).to === value.length &&
        boxes.every((span, index) => index === 0 || !value.slice(boxes[index - 1].to, span.from).trim())) return false;
  }
  for (const box of scanStyleInline(line, "latex").filter(span => span.type === "latex_box").reverse()) {
    line = line.slice(0, box.from) + line.slice(box.contentFrom, box.contentTo) + line.slice(box.to);
  }
  for (const span of scanStyleInline(line, "latex").filter(span => "textWrapper" in span && span.textWrapper).reverse()) {
    line = line.slice(0, span.from) + line.slice(span.contentFrom, span.contentTo) + line.slice(span.to);
  }
  // A moderncv entry is safe when its editable description is; the fields are shown as structure.
  const entry = cvEntryRange(line);
  if (entry) return isLatexUnsafe(line.slice(entry.bodyStart, entry.bodyEnd), environments);
  for (const span of scanInlineCode(line, "latex").filter(item => item.code).reverse()) {
    line = line.slice(0, span.from) + " " + line.slice(span.to);
  }
  line = line.replace(/(?<!\\)%[^\n]*$/, "");
  // The escapes that escapeNativeText spells as commands are prose, also alone on a line.
  line = line.replace(/(?<!\\)\\text(?:backslash|asciitilde|asciicircum)\{\}/g, "");
  // Protect only the five simple legacy font groups. Nested braces remain
  // ambiguous and therefore stay in a source block.
  // Commands inside math are package syntax, not prose macros. Keep inline
  // formulae editable even when they contain commands outside our text parser.
  line = line.replace(/\\(?:begin|end)\{(?:questions|parts|choices|oneparchoices|solution|IEEEkeywords)\}/g, " ")
    .replace(/\\(?:question|part|choice|CorrectChoice)(?:\[[^\]\r\n]*\])?/g, " ");
  const outsideMath = line
    .replace(/\$\$?[\s\S]*?\$\$?/g, " ")
    .replace(/\\\([\s\S]*?\\\)/g, " ")
    .replace(/\\\[[\s\S]*?\\\]/g, " ")
    .replace(/\\begin\{math\}[\s\S]*?\\end\{math\}/g, " ");
  const env = /\\begin\s*\{([^}]+)\}/.exec(outsideMath);
  if (env && !environments.has(env[1])) return true;
  const withoutLegacy = outsideMath.replace(/\{\\(?:bf|it|em|bfseries|itshape)\s+([^{}]*)\}/g, " ");
  if (withoutLegacy !== outsideMath && /\{\\(?:bf|it|em|bfseries|itshape)\s+[^{}]*\{/.test(outsideMath)) return true;
  let unsupported = false;
  for (const m of withoutLegacy.matchAll(/\\([A-Za-z@]+)/g)) {
    let precedingSlashes = 0;
    for (let at = m.index - 1; at >= 0 && withoutLegacy[at] === "\\"; at--) precedingSlashes++;
    // A word after repeated backslashes belongs to prose after paired `\\`
    // line-break commands, not to a control word beginning at the final slash.
    if (precedingSlashes % 2) continue;
    if (m[1] === "begin" || m[1] === "end") continue;
    if (!supportedLatexCommands.has(m[1])) unsupported = true;
  }
  if (!unsupported) return false;
  const tokens = scanUnknownInline(line, "latex", supportedLatexCommands);
  if (!tokens.length) return true;
  let remainder = line;
  for (const token of [...tokens].reverse()) remainder = remainder.slice(0, token.from) + remainder.slice(token.to);
  const beamerVisibility = /^\\(?:visible|invisible)<[0-9,*+.-]+>\{[^{}\\%$\r\n]*\}$/;
  if (tokens.every(token => beamerVisibility.test(token.value)) && !remainder.trim()) return false;
  return !/[\p{L}\p{N}]/u.test(remainder);
}

function latexPrimitiveDefinitionLine(line) {
  const value = line.replace(/\r?\n$/, "");
  let at = /^\s*/.exec(value)[0].length;
  at += /^(?:\\long\s*)?/.exec(value.slice(at))[0].length;
  const command = /^\\(def|let)(?![A-Za-z@])/.exec(value.slice(at));
  if (!command) return false;
  at += command[0].length;
  while (/[ \t]/.test(value[at] || "")) at++;
  const target = /^\\[A-Za-z@]+/.exec(value.slice(at));
  if (!target) return false;
  at += target[0].length;
  if (command[1] === "let") {
    while (/[ \t]/.test(value[at] || "")) at++;
    if (value[at] === "=") at++;
    while (/[ \t]/.test(value[at] || "")) at++;
    const replacement = /^\\[A-Za-z@]+/.exec(value.slice(at));
    if (!replacement) return false;
    at += replacement[0].length;
  } else {
    const groupAt = value.indexOf("{", at);
    if (groupAt < 0) return false;
    const end = balancedGroupEnd(value, groupAt, "{", "}");
    if (end == null) return false;
    at = end;
  }
  return /^(?:[ \t]*(?:%.*)?)$/.test(value.slice(at));
}

function latexCounterTargetLine(line) {
  const value = line.replace(/\r?\n$/, "");
  return /^\s*\\refstepcounter\s*\{[^{}]+\}[ \t]*\\label\s*\{[^{}]+\}[ \t]*(?:%.*)?$/.test(value);
}

function isTypstUnsafe(line, containers = new Map(), quoteBlock = false) {
  if (/^\s*\$\s(?:\\.|[^$])*?\s\$(?:\s*<[^<>]+>)?\s*$/.test(line)) return false;
  const symbols = /^\s*#(?:sym|emoji)\./.test(line) ? scanSymbols(line, "typst") : [];
  if (symbols.length) {
    let remainder = line;
    for (const item of symbols.slice().reverse()) remainder = remainder.slice(0, item.from) + remainder.slice(item.to);
    if (remainder.trim() === "") return false;
  }
  if (typstLiteralRect(line)) return false;
  if (/^\s*#(?:square|circle|(?:page|pad|rect)\([^()]*\))\s*\[/.test(line)) return false;
  if (/^\s*#numbering\(/.test(line) && /\\\s*$/.test(line)) {
    const tokens = scanUnknownInline(line, "typst", supportedTypstBlockCommands);
    if (tokens.length === 1 && line.slice(tokens[0].to).trim() === "\\") return false;
  }
  for (const call of scanTypstPlaceCalls(line).reverse()) {
    if (!line.slice(0, call.from).trim() && !line.slice(call.to).trim()) return true;
    line = line.slice(0, call.from) + " " + line.slice(call.to);
  }
  // Classify surrounding prose independently of supported calls and their URL arguments.
  for (const wrapper of scanTypstInlineObjects(line).reverse()) {
    line = line.slice(0, wrapper.from) + " " + line.slice(wrapper.to);
  }
  // Plain #link(...)[label] is parsed by the dedicated link candidate in
  // core.js. Remove only complete, bounded links before unknown-call checks
  // so the block classifier does not demote an editable standalone link.
  for (const link of findLinkCandidates(line, "typst").reverse()) {
    if (link.editable) line = line.slice(0, link.from) + " " + line.slice(link.to);
  }
  // A bare link is text, whatever characters it holds.
  line = coverTypstBareUrls(line);
  if (/^\s*#(?:set|show|let|for|import|include)\b/.test(line)) return true;
  const blockQuote = typstBlockQuoteArgs(line, { closed: true, blockSet: quoteBlock }) != null;
  const inlineQuote = line.includes("#quote") && scanNestedMarkWrappers(line, "typst").some(item => item.markType === "typst_quote");
  const customNames = new Set(["theorem", "assumption", "proof", "lemma", "proposition", "corollary", "definition", "example", "remark"]);
  const custom = /^\s*#([A-Za-z_][\w-]*)\b/.exec(line)?.[1];
  if (custom && customNames.has(custom) && !containers.has(custom)) return true;
  line = line.replace(/(?<!\\)\/\/[^\n]*$/, "");
  for (const script of scanTypstScripts(line).reverse()) line = line.slice(0, script.from) + line.slice(script.to);
  // Literal box prose is editable inline, so it must not make the whole line unknown.
  for (const box of typstLiteralBoxSpans(line).reverse()) line = line.slice(0, box.from) + line.slice(box.to);
  for (const span of scanTypstLiteralLayout(line).reverse()) line = line.slice(0, span.from) + line.slice(span.to);
  const known = new Set([...supportedTypstBlockCommands, ...(containers instanceof Map ? containers.keys() : containers)]);
  if (/^\s*#grid\s*\(/.test(line)) known.add("grid");
  // The table parser decides on rotated labels; an escaped dollar sign nearby must not hide the call here.
  if (/^\s*#(?:table|figure\(\s*table)\s*\(/.test(line)) known.add("rotate");
  if (parseTypstHeadingCall(line)) known.add("heading");
  if (blockQuote || inlineQuote) known.add("quote");
  const unknown = [...line.matchAll(/(?<!\\)#([A-Za-z_][\w-]*)\b/g)].some(m => !known.has(m[1]));
  if (!unknown) return false;
  const tokens = scanUnknownInline(line, "typst", known);
  if (!tokens.length) return true;
  const scannedWhole = tokens.every(token => {
    const value = token.value.trim();
    const opens = [value.indexOf("("), value.indexOf("[")].filter(index => index >= 0).sort((a, b) => a - b);
    if (!opens.length) return /^#[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+$/.test(value);
    const open = opens[0], delimiter = value[open];
    return balancedGroupEnd(value, open, delimiter, delimiter === "(" ? ")" : "]") === value.length;
  });
  let remainder = line;
  for (const token of [...tokens].reverse()) remainder = remainder.slice(0, token.from) + remainder.slice(token.to);
  const dottedMethods = tokens.every(token => /^#[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+/.test(token.value));
  if (scannedWhole && dottedMethods && /^[ \t]*\\[ \t]*(?:\r?\n)?$/.test(remainder)) return false;
  return !/[\p{L}\p{N}]/u.test(remainder);
}

// The first `#[` on a line that scopes it, when the text before it is safe prose.
function typstScopeOnLine(source, line, lineStart, containers) {
  for (const match of line.matchAll(/#\[/g)) {
    const scope = typstScope(source, lineStart + match.index);
    if (!scope) continue;
    const before = line.slice(0, match.index);
    return before.trim() && isTypstUnsafe(before, containers) ? null : scope;
  }
  return null;
}

function splitLines(source) {
  return source.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function latexBracketDelimiters(line) {
  const code = scanInlineCode(line, "latex");
  const delimiters = [];
  for (let at = 0; at < line.length - 1; at++) {
    if (line[at] !== "\\" || line[at + 1] !== "[" && line[at + 1] !== "]" || code.some(span => span.from <= at && at < span.to)) continue;
    let slashes = 0;
    for (let back = at - 1; back >= 0 && line[back] === "\\"; back--) slashes++;
    if (slashes % 2) continue;
    delimiters.push({ at, open: line[at + 1] === "[" });
    at++;
  }
  return delimiters;
}

// Typst raw block fence starting at `from` (an unindented line). It closes at
// the next run of at least as many backticks, which must sit on a later line
// followed only by spaces, tabs or a <label>. Returns the offset after that
// line, or null when the fence is unclosed or the first close is inline.
function typstFenceEnd(source, from) {
  const opener = /^`{3,}/.exec(source.slice(from))?.[0];
  if (!opener) return null;
  const openLineEnd = source.indexOf("\n", from);
  const close = new RegExp(`\`{${opener.length},}`, "g");
  close.lastIndex = from + opener.length;
  const match = close.exec(source);
  if (!match || (openLineEnd >= 0 && match.index < openLineEnd)) return null;
  const closeEnd = match.index + match[0].length;
  const lineEnd = source.indexOf("\n", closeEnd);
  const rest = source.slice(closeEnd, lineEnd < 0 ? source.length : lineEnd);
  if (!/^[ \t]*(?:<[^<>\s]+>)?[ \t]*\r?$/.test(rest)) return null;
  return lineEnd < 0 ? source.length : lineEnd + 1;
}

export function protect(source, format, { environments = new Map(), typstContainers = new Map(), typstFunctions = new Set(), quoteBlock = false } = {}) {
  if (format !== "latex" && format !== "typst") throw new Error(`Unsupported format ${format}`);
  const lines = splitLines(source);
  const offsets = [];
  let sourceOffset = 0;
  for (const line of lines) { offsets.push(sourceOffset); sourceOffset += line.length; }
  const extraEnvironments = environments instanceof Map ? environments.keys() : environments;
  const latexEnvironments = new Set([...supportedLatexEnvironments, ...extraEnvironments]);
  const chunks = [];
  const covered = format === "typst" ? coverTypstBareUrls(source) : source;
  const coveredLines = covered === source ? lines : splitLines(covered);
  const typstScripts = format === "typst" ? scanTypstScripts(covered) : [];
  let typstScriptCursor = 0;
  let inLatexBracketMath = false;
  let typstQuoteBlock = quoteBlock;
  // Whole chunks are self-contained: prose never joins them, and they never join each other.
  // Blank lines after one still belong to it.
  const append = (raw, text, whole = false) => {
    const last = chunks.at(-1);
    if (last && (!text.trim() || (!whole && !last.whole && !raw && !last.raw))) last.text += text;
    else chunks.push(whole ? { raw, text, whole } : { raw, text });
  };
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i];
    const latex = format === "latex";
    if (!latex) {
      const quoteSetting = /^#set\s+quote\s*\(\s*block\s*:\s*(true|false)\s*\)$/.exec(text.trim());
      if (quoteSetting) typstQuoteBlock = quoteSetting[1] === "true";
    }
    const codeEnd = latex && !inLatexBracketMath ? latexCodeBoundary(source, offsets[i]) : null;
    if (codeEnd != null) {
      const codeStart = offsets[i];
      while (i + 1 < lines.length && offsets[i + 1] < codeEnd) i++;
      append(true, source.slice(codeStart, codeEnd), true);
      const remainder = source.slice(codeEnd, offsets[i] + lines[i].length);
      if (remainder) append(false, remainder, true);
      continue;
    }
    const bracketDelimiters = latex ? latexBracketDelimiters(text) : [];
    if (latex && (inLatexBracketMath || bracketDelimiters.some(token => token.open))) {
      append(false, text);
      for (const token of bracketDelimiters) inLatexBracketMath = token.open;
      continue;
    }
    if (!latex) {
      const fenceEnd = /^`{3,}/.test(text) ? typstFenceEnd(source, offsets[i]) : null;
      if (fenceEnd != null) {
        const fenceStart = offsets[i];
        while (i + 1 < lines.length && offsets[i + 1] < fenceEnd) i++;
        append(true, source.slice(fenceStart, fenceEnd));
        continue;
      }
      const lineStart = offsets[i], lineEnd = lineStart + text.length;
      while (typstScriptCursor < typstScripts.length && typstScripts[typstScriptCursor].from < lineStart) typstScriptCursor++;
      const range = typstScripts[typstScriptCursor];
      const script = range?.from >= lineStart && range.from < lineEnd && range.to > lineEnd ? range : null;
      if (script) {
        while (i + 1 < lines.length && offsets[i + 1] < script.to) text += lines[++i];
        append(false, text);
        continue;
      }
      // A call or scope with its own lines is one whole chunk, so its brackets never show as prose.
      const literalEnd = typstLiteralContextEnd(source, lineStart);
      if (literalEnd != null && !source.slice(literalEnd, source.indexOf("\n", literalEnd) < 0 ? source.length : source.indexOf("\n", literalEnd)).trim()) {
        while (i + 1 < lines.length && offsets[i] + lines[i].length < literalEnd) text += lines[++i];
        append(false, text, true);
        continue;
      }
      const call = typstContentCall(source, lineStart, typstContainers, typstFunctions);
      if (call) {
        while (i + 1 < lines.length && offsets[i] + lines[i].length < call.end) text += lines[++i];
        append(false, text, true);
        continue;
      }
      const scope = typstScopeOnLine(source, lines[i], lineStart, typstContainers);
      if (scope) {
        if (scope.from > lineStart) append(false, source.slice(lineStart, scope.from));
        while (i + 1 < lines.length && offsets[i] + lines[i].length < scope.end) i++;
        append(false, source.slice(scope.from, offsets[i] + lines[i].length), true);
        continue;
      }
    }
    if (latex && /\\begin\{(?:enumerate\*|inparaenum)\}/.test(text)) {
      const start = offsets[i] + /\\begin\{(?:enumerate\*|inparaenum)\}/.exec(text).index;
      const inlineRange = latexEnvironment(source, start);
      if (inlineRange) {
        while (i + 1 < lines.length && offsets[i + 1] < inlineRange.end) text += lines[++i];
        append(!parseLatexLayout(text, () => []), text);
        continue;
      }
    }
    const env = latex && /^\s*\\begin\{([^}]+)\}/.exec(text)?.[1];
    if (env) {
      const range = latexEnvironment(source, offsets[i] + (text.match(/^\s*/)?.[0].length || 0));
      if (range) {
        while (i + 1 < lines.length && offsets[i + 1] < range.end) text += lines[++i];
      } else {
        while (i + 1 < lines.length) text += lines[++i];
      }
      const math = /^(equation|align|gather)\*?$/.test(env);
      if (range && /^table\*?$/.test(env)) {
        append(!parseLatexTableFloat(text, () => []) && !parseLatexThreeParttable(text, () => []), text);
        continue;
      }
      if (range && env === "threeparttable") {
        append(!parseLatexThreeParttable(text, () => []), text);
        continue;
      }
      if (range && env === "tblr" && !parseLatexTableStructure(text)) {
        append(true, text, true);
        continue;
      }
      // A longtable the table parser accepts is a whole block; its unparsed fallback is still raw.
      if (range && (env === "longtable" || env === "tblr") && parseLatexTableStructure(text)) {
        append(false, text, true);
        continue;
      }
      if (range && env === "algorithm") {
        append(!parseLatexBeamerOrAlgorithm(text, () => []), text);
        continue;
      }
      // Generated lists and lists with unsupported declarations must keep their native source.
      if (range && (env === "itemize" || env === "enumerate") && !latexListParts(text)) {
        append(true, text);
        continue;
      }
      append(!range || !latexEnvironments.has(env) || (!math && env !== "frontmatter" && isLatexUnsafe(text, latexEnvironments)), text);
      continue;
    }
    if (latex && (latexPrimitiveDefinitionLine(text) || latexCounterTargetLine(text))) {
      append(true, text);
      continue;
    }
    // A user environment definition is one raw chunk across its lines, so its
    // \par and \medskip code never leaks out as a paragraph.
    const definitionEnd = latex ? latexEnvironmentDefinitionEnd(source, offsets[i]) : null;
    if (definitionEnd != null) {
      while (i + 1 < lines.length && offsets[i + 1] < definitionEnd) text += lines[++i];
      append(true, text);
      continue;
    }
    // Consume multiline arguments as one unit. Never interpret their body as
    // a new top-level section, even when it contains blank lines.
    if (latex ? /\\[A-Za-z@]+/.test(text) : /#[\p{L}\p{N}_]/u.test(coveredLines[i])) {
      const balance = latex ? line => {
        const code = line.replace(/\\./g, "").replace(/"[^"]*"/g, "");
        return (code.match(/\{/g)?.length || 0) - (code.match(/\}/g)?.length || 0);
      } : typstBrackets();
      let depth = balance(coveredLines[i]);
      const start = i;
      let firstBlank = -1;
      while (depth > 0 && i + 1 < lines.length) {
        const line = coveredLines[++i];
        if (firstBlank < 0 && !line.trim()) firstBlank = i;
        depth += balance(line);
      }
      // A valid argument can contain paragraphs. Only recover at a blank
      // line once we know the expression never closes.
      if (depth > 0 && firstBlank >= 0) i = firstBlank;
      if (i > start) text = source.slice(offsets[start], offsets[i] + lines[i].length);
      const structuredTable = latex && parseLatexTableStructure(text);
      // Only a wrapped longtable gets here; the visual table has no form for its wrapper.
      append(depth !== 0 || structuredTable?.environment === "longtable" || (latex ? !structuredTable && isLatexUnsafe(text) : isTypstUnsafe(text, typstContainers, typstQuoteBlock)), text, firstBlank >= 0 || Boolean(structuredTable));
    } else append(false, text);
  }
  return chunks;
}
